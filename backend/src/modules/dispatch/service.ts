import { pool, withTransaction } from '../../db/pool'
import { conflict, forbidden, notFound } from '../../utils/errors'
import { logger } from '../../utils/logger'
import { changeStatus } from '../emergencies/stateMachine'
import { getEmergencyCase } from '../emergencies/emergencies.service'
import { recommendHospital } from '../routing/recommend'
import { cancelAttemptTimeout } from './scheduler'
import { offerNext } from './engine'
import { emitToRoom } from '../../realtime/events'
import type { EmergencyCase } from '../../types/contract'

export async function acceptAttempt(
  attemptId: string,
  actorUserId?: string | null
): Promise<EmergencyCase> {
  let caseCode: string = ''
  let ambulanceId: string = ''
  let ambulanceLabel: string = ''
  let vehicleNumber: string | null = null
  let driverId: string | null = null
  let driverName: string | null = null
  let driverPhone: string | null = null
  let hospitalId: string | null = null
  let etaMinutes: number = 0
  let emergencyType: string = ''
  let severity: string = ''
  let preAlertId: string | null = null
  let preAlertCreatedAt: string | null = null

  await withTransaction(async (client) => {
    // 1. Lock dispatch attempt FOR UPDATE
    const attemptRes = await client.query(
      `SELECT da.id, da.emergency_id, da.ambulance_id, da.attempt_no, da.outcome, da.expires_at,
              e.case_code, e.pickup_lat, e.pickup_lng, e.pickup_address, e.reporter_name, e.reporter_phone, e.description, e.type, e.severity, e.status as case_status,
              a.label as amb_label, a.vehicle_number as amb_vehicle_number, a.driver_id, a.status as amb_status,
              u.name as driver_name, u.phone as driver_phone
       FROM dispatch_attempts da
       JOIN emergencies e ON da.emergency_id = e.id
       JOIN ambulances a ON da.ambulance_id = a.id
       LEFT JOIN users u ON a.driver_id = u.id
       WHERE da.id = $1
       FOR UPDATE OF da, e, a`,
      [attemptId]
    )

    if (attemptRes.rows.length === 0) {
      throw notFound('Dispatch attempt')
    }

    const row = attemptRes.rows[0]
    caseCode = row.case_code
    ambulanceId = row.ambulance_id
    ambulanceLabel = row.amb_label
    vehicleNumber = row.amb_vehicle_number || null
    driverId = row.driver_id || null
    driverName = row.driver_name || null
    driverPhone = row.driver_phone || null
    emergencyType = row.type
    severity = row.severity

    // 2. Validate pending status and non-expired
    const now = new Date()
    if (row.outcome !== 'pending' || new Date(row.expires_at) <= now) {
      throw conflict('Offer has expired or was already answered.')
    }

    // 3. Driver authorization
    if (actorUserId && row.driver_id && row.driver_id !== actorUserId) {
      // Check if actor is an admin
      const userRes = await client.query('SELECT role FROM users WHERE id = $1', [actorUserId])
      const userRole = userRes.rows[0]?.role
      if (userRole !== 'admin') {
        throw forbidden('You are not authorized to accept this dispatch offer.')
      }
    }

    // 4. Mark attempt accepted
    await client.query(
      `UPDATE dispatch_attempts
       SET outcome = 'accepted', responded_at = now()
       WHERE id = $1`,
      [attemptId]
    )

    // 5. Run hospital recommendation pipeline
    const pickup = { lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) }
    const recResult = await recommendHospital({
      pickup,
      emergencyType: row.type,
      severity: row.severity,
      client,
    })

    const chosenHospital = recResult.recommended?.hospital
    hospitalId = chosenHospital ? chosenHospital.id : null
    etaMinutes = Math.max(1, Math.round(recResult.etaMinutes || 10))

    // 6. Mark ambulance busy
    await client.query(
      `UPDATE ambulances SET status = 'busy', updated_at = now() WHERE id = $1`,
      [row.ambulance_id]
    )

    // 7. Update emergency record
    await client.query(
      `UPDATE emergencies
       SET assigned_ambulance_id = $1,
           hospital_id = $2,
           hospital_reason = $3,
           eta_minutes = $4,
           route_polyline = $5,
           route_distance_km = $6,
           eta_source = $7,
           updated_at = now()
       WHERE id = $8`,
      [
        row.ambulance_id,
        hospitalId,
        recResult.reason,
        etaMinutes,
        JSON.stringify(recResult.geometry),
        recResult.distanceKm,
        recResult.etaSource,
        row.emergency_id,
      ]
    )

    // 8. Atomic status transition
    await changeStatus(
      client,
      row.emergency_id,
      'assigned',
      { id: actorUserId || row.driver_id, role: 'driver' },
      `Offer accepted by ambulance ${row.amb_label}`
    )

    // Create a durable hospital pre-alert in the same transaction as dispatch.
    // This guarantees the alert is only visible once ambulance + hospital assignment commit.
    if (hospitalId) {
      const hospitalRes = await client.query(
        'SELECT name, address, phone FROM hospitals WHERE id = $1', [hospitalId]
      )
      const hospital = hospitalRes.rows[0]
      const metadata = {
        kind: 'pre_alert',
        caseCode,
        emergencyType,
        severity,
        patientName: row.reporter_name || null,
        patientPhone: row.reporter_phone || null,
        description: row.description || null,
        pickupAddress: row.pickup_address || null,
        pickupLat: Number(row.pickup_lat),
        pickupLng: Number(row.pickup_lng),
        ambulanceLabel: row.amb_label,
        ambulanceVehicleNumber: row.amb_vehicle_number,
        hospitalName: hospital?.name || 'Selected hospital',
        hospitalAddress: hospital?.address || null,
        hospitalPhone: hospital?.phone || null,
        etaMinutes,
      }
      const alertRes = await client.query(
        `INSERT INTO alerts (type, message, emergency_id, target_role, hospital_id, metadata)
         VALUES ('hospital', $1, $2, 'hospital', $3, $4::jsonb)
         ON CONFLICT (emergency_id) WHERE type = 'hospital' AND metadata->>'kind' = 'pre_alert'
         DO UPDATE SET message = EXCLUDED.message, hospital_id = EXCLUDED.hospital_id, metadata = EXCLUDED.metadata
         RETURNING id, created_at`,
        [`Incoming emergency ${caseCode}: ${emergencyType} (${severity}). Ambulance ${row.amb_label} dispatched; ETA ${etaMinutes} min.`, row.emergency_id, hospitalId, JSON.stringify(metadata)]
      )
      preAlertId = alertRes.rows[0].id
      preAlertCreatedAt = new Date(alertRes.rows[0].created_at).toISOString()
    }
  })

  // Cancel in-memory timer
  cancelAttemptTimeout(attemptId)

  // POST-COMMIT EMITS
  const acceptedPayload = {
    attemptId,
    caseId: caseCode,
    ambulanceId,
    ambulanceLabel,
    vehicleNumber,
    driverId: actorUserId || driverId || undefined,
    driverName,
    driverPhone,
    emergencyType,
    severity,
  }
  emitToRoom(`driver:${ambulanceId}`, 'dispatch:accepted', acceptedPayload)
  emitToRoom('role:admin', 'dispatch:accepted', acceptedPayload)
  emitToRoom(`case:${caseCode}`, 'dispatch:accepted', acceptedPayload)

  const statusPayload = {
    caseId: caseCode,
    status: 'assigned' as const,
    note: `Ambulance assigned to case ${caseCode}`,
    timestamp: new Date().toISOString(),
  }
  emitToRoom('role:admin', 'case:status', statusPayload)
  emitToRoom(`case:${caseCode}`, 'case:status', statusPayload)

  if (hospitalId) {
    if (preAlertId) {
      const alertPayload = {
        id: preAlertId,
        type: 'hospital' as const,
        message: `Hospital pre-alert sent for case ${caseCode}`,
        emergencyId: caseCode,
        targetRole: 'hospital' as const,
        hospitalId,
        createdAt: preAlertCreatedAt || new Date().toISOString(),
      }
      emitToRoom('role:admin', 'alert:new', alertPayload)
      emitToRoom(`hospital:${hospitalId}`, 'alert:new', alertPayload)
    }
    emitToRoom(`hospital:${hospitalId}`, 'hospital:incoming', {
      hospitalId,
      caseId: caseCode,
      ambulanceId,
      etaMinutes,
      emergencyType,
      severity,
    })
  }

  // End linked call session
  await pool.query(
    `UPDATE call_sessions
     SET status = 'completed', ended_at = now(), end_reason = 'accepted_by_driver'
     WHERE dispatch_attempt_id = $1 AND status IN ('ringing', 'in_progress')`,
    [attemptId]
  )

  return getEmergencyCase(caseCode)
}

export async function rejectAttempt(
  attemptId: string,
  actorUserId?: string | null,
  reason?: string
): Promise<void> {
  let caseCode: string = ''
  let ambulanceId: string = ''

  await withTransaction(async (client) => {
    const attemptRes = await client.query(
      `SELECT da.id, da.emergency_id, da.ambulance_id, da.outcome, da.expires_at,
              e.case_code, a.driver_id, a.label
       FROM dispatch_attempts da
       JOIN emergencies e ON da.emergency_id = e.id
       JOIN ambulances a ON da.ambulance_id = a.id
       WHERE da.id = $1
       FOR UPDATE`,
      [attemptId]
    )

    if (attemptRes.rows.length === 0) {
      throw notFound('Dispatch attempt')
    }

    const row = attemptRes.rows[0]
    caseCode = row.case_code
    ambulanceId = row.ambulance_id

    if (row.outcome !== 'pending') {
      throw conflict('Offer is no longer pending.')
    }

    // Driver authorization check
    if (actorUserId && row.driver_id && row.driver_id !== actorUserId) {
      const userRes = await client.query('SELECT role FROM users WHERE id = $1', [actorUserId])
      if (userRes.rows[0]?.role !== 'admin') {
        throw forbidden('You are not authorized to reject this offer.')
      }
    }

    // Mark attempt rejected
    await client.query(
      `UPDATE dispatch_attempts
       SET outcome = 'rejected', responded_at = now()
       WHERE id = $1`,
      [attemptId]
    )

    // Record history
    await client.query(
      `INSERT INTO emergency_status_history (emergency_id, from_status, to_status, changed_by, note)
       VALUES ($1, 'offered', 'offered', $2, $3)`,
      [row.emergency_id, actorUserId || row.driver_id, `Rejected by ambulance ${row.label}: ${reason || 'No reason specified'}`]
    )
  })

  cancelAttemptTimeout(attemptId)

  emitToRoom(`driver:${ambulanceId}`, 'dispatch:rejected', {
    attemptId,
    caseId: caseCode,
    ambulanceId,
    reason,
  })

  emitToRoom('role:admin', 'dispatch:rejected', {
    attemptId, caseId: caseCode, ambulanceId, reason,
  })
  emitToRoom('role:admin', 'alert:new', {
    id: attemptId, type: 'dispatch',
    message: `Driver rejected dispatch offer for ${caseCode}. Automatic reassignment initiated.`,
    emergencyId: caseCode, targetRole: 'admin', createdAt: new Date().toISOString(),
  })

  // End linked call session
  await pool.query(
    `UPDATE call_sessions
     SET status = 'completed', ended_at = now(), end_reason = 'rejected_by_driver'
     WHERE dispatch_attempt_id = $1 AND status IN ('ringing', 'in_progress')`,
    [attemptId]
  )

  // Proceed immediately to next candidate
  try {
    await offerNext(caseCode)
  } catch (err) {
    logger.error({ err, caseCode }, 'Failed to offer next candidate after reject')
  }
}

export async function timeoutAttempt(attemptId: string): Promise<void> {
  let caseCode: string = ''
  let ambulanceId: string = ''

  await withTransaction(async (client) => {
    const attemptRes = await client.query(
      `SELECT da.id, da.emergency_id, da.ambulance_id, da.outcome,
              e.case_code, a.label
       FROM dispatch_attempts da
       JOIN emergencies e ON da.emergency_id = e.id
       JOIN ambulances a ON da.ambulance_id = a.id
       WHERE da.id = $1
       FOR UPDATE`,
      [attemptId]
    )

    if (attemptRes.rows.length === 0) return

    const row = attemptRes.rows[0]
    if (row.outcome !== 'pending') return

    caseCode = row.case_code
    ambulanceId = row.ambulance_id

    // Mark attempt timed_out
    await client.query(
      `UPDATE dispatch_attempts
       SET outcome = 'timed_out', responded_at = now()
       WHERE id = $1`,
      [attemptId]
    )

    // Record history
    await client.query(
      `INSERT INTO emergency_status_history (emergency_id, from_status, to_status, note)
       VALUES ($1, 'offered', 'offered', $2)`,
      [row.emergency_id, `Dispatch attempt for ambulance ${row.label} timed out with no response`]
    )
  })

  cancelAttemptTimeout(attemptId)

  if (caseCode) {
    emitToRoom(`driver:${ambulanceId}`, 'dispatch:timeout', {
      attemptId,
      caseId: caseCode,
      ambulanceId,
    })

    emitToRoom('role:admin', 'dispatch:timeout', {
      attemptId, caseId: caseCode, ambulanceId,
    })
    emitToRoom('role:admin', 'alert:new', {
      id: attemptId, type: 'dispatch',
      message: `Driver response timeout for ${caseCode}. Searching for the next available ambulance.`,
      emergencyId: caseCode, targetRole: 'admin', createdAt: new Date().toISOString(),
    })

    // End call session as missed
    await pool.query(
      `UPDATE call_sessions
       SET status = 'missed', ended_at = now(), end_reason = 'timed_out'
       WHERE dispatch_attempt_id = $1 AND status IN ('ringing', 'in_progress')`,
      [attemptId]
    )

    // Offer next candidate
    try {
      await offerNext(caseCode)
    } catch (err) {
      logger.error({ err, caseCode }, 'Failed to offer next candidate after timeout')
    }
  }
}
