import { pool, withTransaction } from '../../db/pool'
import { env } from '../../config/env'
import { conflict, forbidden, notFound } from '../../utils/errors'
import { logger } from '../../utils/logger'
import { changeStatus } from '../emergencies/stateMachine'
import { getEmergencyCase } from '../emergencies/emergencies.service'
import { recommendHospital } from '../routing/recommend'
import { cancelAttemptTimeout } from './scheduler'
import { offerNext } from './engine'
import { emitToRoom, emitToAll } from '../../realtime/events'
import type { EmergencyCase } from '../../types/contract'

export async function acceptAttempt(
  attemptId: string,
  actorUserId?: string | null
): Promise<EmergencyCase> {
  let caseCode: string = ''
  let ambulanceId: string = ''
  let hospitalId: string | null = null
  let etaMinutes: number = 0
  let emergencyType: string = ''
  let severity: string = ''
  let preAlertId: string | null = null
  let preAlertCreatedAt: string | null = null
  let cancelledAttempts: Array<{ id: string; ambulance_id: string }> = []

  await withTransaction(async (client) => {
    // Lock the emergency FIRST, then its request row. This consistent lock order
    // prevents deadlocks when two different ambulance offers are accepted together.
    const ownerRes = await client.query('SELECT emergency_id FROM dispatch_attempts WHERE id = $1', [attemptId])
    if (ownerRes.rows.length === 0) throw notFound('Dispatch attempt')
    const emergencyId = ownerRes.rows[0].emergency_id
    const caseLock = await client.query(
      'SELECT assigned_ambulance_id, status FROM emergencies WHERE id = $1 FOR UPDATE',
      [emergencyId]
    )
    if (caseLock.rows.length === 0) throw notFound('Emergency')

    // With the emergency lock held, no competing acceptance can update this batch.
    const attemptRes = await client.query(
      `SELECT da.id, da.emergency_id, da.ambulance_id, da.attempt_no, da.outcome, da.expires_at,
              e.case_code, e.pickup_lat, e.pickup_lng, e.pickup_address, e.reporter_name, e.reporter_phone, e.description, e.type, e.severity, e.status as case_status, e.dispatch_assignee_id,
              a.label as amb_label, a.vehicle_number as amb_vehicle_number, a.driver_id, a.status as amb_status
       FROM dispatch_attempts da
       JOIN emergencies e ON da.emergency_id = e.id
       JOIN ambulances a ON da.ambulance_id = a.id
       WHERE da.id = $1
       FOR UPDATE OF da`,
      [attemptId]
    )
    if (attemptRes.rows.length === 0) throw notFound('Dispatch attempt')
    const row = attemptRes.rows[0]
    if (caseLock.rows[0]?.assigned_ambulance_id || ['assigned','en_route','reached_patient','heading_to_hospital','handed_over','completed','cancelled'].includes(caseLock.rows[0]?.status)) {
      throw conflict('Another ambulance has already accepted this emergency.')
    }
    caseCode = row.case_code
    ambulanceId = row.ambulance_id
    emergencyType = row.type
    severity = row.severity

    // 2. Validate pending status and non-expired
    const now = new Date()
    if (row.outcome !== 'pending' || new Date(row.expires_at) <= now) {
      throw conflict('Offer has expired or was already answered.')
    }

    // Public demo acceptance: any listed ambulance can accept without a driver login.
    // The emergency row lock guarantees that only the first valid acceptance wins.

    // 4. Mark attempt accepted. The emergency row lock above serializes competing accepts.
    await client.query(
      `UPDATE dispatch_attempts
       SET outcome = 'accepted', responded_at = now(), accepted_at = now()
       WHERE id = $1`,
      [attemptId]
    )

    // Cancel every other outstanding driver request for this case immediately.
    const cancelledRes = await client.query(
      `UPDATE dispatch_attempts SET outcome = 'cancelled', responded_at = now()
       WHERE emergency_id = $1 AND id <> $2 AND outcome = 'pending'
       RETURNING id, ambulance_id`, [row.emergency_id, attemptId]
    )
    cancelledAttempts = cancelledRes.rows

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
    etaMinutes = Math.max(1, Math.round(Number(recResult.etaMinutes) || 10))

    // 6. Mark ambulance busy
    await client.query(
      `UPDATE ambulances SET status = 'busy', updated_at = now() WHERE id = $1`,
      [row.ambulance_id]
    )

    // 7. Update emergency record
    await client.query(
      `UPDATE emergencies
       SET assigned_ambulance_id = $1,
           dispatch_assignee_id = $1,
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
  for (const pending of cancelledAttempts) {
    cancelAttemptTimeout(pending.id)
    emitToRoom(`driver:${pending.ambulance_id}`, 'dispatch:cancelled', { attemptId: pending.id, caseId: caseCode, reason: 'Another driver accepted the request.' })
    emitToRoom('role:admin', 'dispatch:cancelled', { attemptId: pending.id, caseId: caseCode, ambulanceId: pending.ambulance_id })
  }
  if (cancelledAttempts.length) {
    await pool.query(
      `UPDATE call_sessions SET status = 'completed', ended_at = now(), end_reason = 'another_driver_accepted'
       WHERE dispatch_attempt_id = ANY($1::uuid[]) AND status IN ('ringing', 'in_progress')`,
      [cancelledAttempts.map(item => item.id)]
    )
  }

  // POST-COMMIT EMITS
  emitToRoom(`driver:${ambulanceId}`, 'dispatch:accepted', {
    attemptId,
    caseId: caseCode,
    ambulanceId,
    driverId: actorUserId || undefined,
  })

  emitToRoom('role:admin', 'dispatch:accepted', {
    attemptId, caseId: caseCode, ambulanceId, driverId: actorUserId || undefined,
  })

  emitToAll('emergency:resolved', {
    caseId: caseCode, ambulanceId, outcome: 'accepted',
  })
  emitToAll('request:update', {
    attemptId, caseId: caseCode, ambulanceId, status: 'accepted', respondedAt: new Date().toISOString(),
  })
  for (const pending of cancelledAttempts) {
    emitToAll('request:update', {
      attemptId: pending.id, caseId: caseCode, ambulanceId: pending.ambulance_id, status: 'cancelled',
    })
  }

  emitToRoom('role:admin', 'case:status', {
    caseId: caseCode,
    status: 'assigned',
    note: `Ambulance assigned to case ${caseCode}`,
    timestamp: new Date().toISOString(),
  })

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
       SET outcome = 'rejected', responded_at = now(), rejection_reason = $2
       WHERE id = $1`,
      [attemptId, reason || 'Driver unavailable']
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

  // Wait until every driver in this request batch has responded before starting another batch.
  const stillPending = await pool.query(
    `SELECT 1 FROM dispatch_attempts da JOIN emergencies e ON e.id = da.emergency_id
     WHERE e.case_code = $1 AND da.outcome = 'pending' LIMIT 1`, [caseCode]
  )
  if (stillPending.rows.length === 0) {
    try { await offerNext(caseCode) }
    catch (err) { logger.error({ err, caseCode }, 'Failed to offer next candidate after rejection batch') }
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

    // Mark attempt expired
    await client.query(
      `UPDATE dispatch_attempts
       SET outcome = 'expired', responded_at = now()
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
    emitToAll('request:update', {
      attemptId, caseId: caseCode, ambulanceId, status: 'expired', respondedAt: new Date().toISOString(),
    })
    emitToRoom('role:admin', 'alert:new', {
      id: attemptId, type: 'dispatch',
      message: `All nearby driver requests expired for ${caseCode}. Dispatcher action required.`,
      emergencyId: caseCode, targetRole: 'admin', createdAt: new Date().toISOString(),
    })

    // End call session as missed
    await pool.query(
      `UPDATE call_sessions
       SET status = 'missed', ended_at = now(), end_reason = 'timed_out'
       WHERE dispatch_attempt_id = $1 AND status IN ('ringing', 'in_progress')`,
      [attemptId]
    )

    // Close the batch only when every parallel request has expired. Do not
    // silently start another round: the dispatcher must explicitly reassign/retry.
    const stillPending = await pool.query(
      `SELECT 1 FROM dispatch_attempts da JOIN emergencies e ON e.id = da.emergency_id
       WHERE e.case_code = $1 AND da.outcome = 'pending' LIMIT 1`, [caseCode]
    )
    if (stillPending.rows.length === 0) {
      const emergency = await pool.query(
        `SELECT id, case_code FROM emergencies WHERE case_code = $1 LIMIT 1`, [caseCode]
      )
      if (emergency.rows[0]) {
        emitToAll('emergency:resolved', {
          emergencyId: emergency.rows[0].id, caseId: caseCode, outcome: 'expired',
          message: 'No driver accepted within the response window. Reassign or retry dispatch.',
        })
        emitToRoom('role:admin', 'alert:new', {
          id: attemptId, type: 'dispatch',
          message: `No response for ${caseCode}. All nearby driver requests expired; dispatcher action required.`,
          emergencyId: emergency.rows[0].id, targetRole: 'admin', createdAt: new Date().toISOString(),
        })
      }
    }
  }
}


// On backend restart, repair the latest 20 waiting/offered demo emergencies too.
// This prevents old rows with no dispatch attempt from remaining "Awaiting ambulance".
export async function reconcileRecentDemoEmergencies(): Promise<void> {
  if (!env.SIMULATION_ENABLED) return
  const recent = await pool.query(
    `SELECT e.id, e.case_code
     FROM emergencies e
     WHERE e.status IN ('waiting', 'offered')
       AND e.assigned_ambulance_id IS NULL
     ORDER BY e.created_at DESC
     LIMIT 20`
  )
  for (const emergency of recent.rows) {
    try {
      const pending = await pool.query(
        `SELECT id FROM dispatch_attempts
         WHERE emergency_id = $1 AND outcome = 'pending' AND expires_at > now()
         ORDER BY attempt_no ASC`,
        [emergency.id]
      )
      if (pending.rows.length) {
        // Existing pending offers retain their original server-side expiry.
        // Never auto-accept after restart; the driver must explicitly respond.
      } else {
        await offerNext(emergency.case_code)
      }
    } catch (err) {
      logger.error({ err, caseCode: emergency.case_code }, 'Failed to reconcile recent demo emergency')
    }
  }
}
