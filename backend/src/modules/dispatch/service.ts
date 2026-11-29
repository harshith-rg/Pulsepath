import { pool, withTransaction } from '../../db/pool'
import { badRequest, conflict, forbidden, notFound } from '../../utils/errors'
import { logger } from '../../utils/logger'
import { env } from '../../config/env'
import { changeStatus } from '../emergencies/stateMachine'
import { getEmergencyCase } from '../emergencies/emergencies.service'
import { recommendHospital } from '../routing/recommend'
import { getRoutingProvider } from '../routing/router'
import { HaversineProvider } from '../routing/providers/haversine'
import { cancelAttemptTimeout } from './scheduler'
import { offerNext } from './engine'
import { emitToRoom, emitToAll } from '../../realtime/events'
import type { EmergencyCase, RouteSegment } from '../../types/contract'
import type { RouteResult } from '../routing/types'

/**
 * Validates and rounds a route duration (in minutes) for persistence into the
 * integer `emergencies.eta_minutes` column.
 *
 * Rounding rule: nearest integer via `Math.round`, preserving `0` for
 * zero-minute ETAs without forcing a 1-minute minimum. Rejects non-finite
 * (`NaN`, `Infinity`, `-Infinity`) or negative values before any DB write.
 */
export function normalizePersistedEtaMinutes(etaMinutes: number): number {
  if (typeof etaMinutes !== 'number' || !Number.isFinite(etaMinutes) || etaMinutes < 0) {
    throw badRequest(`Invalid route ETA received from routing provider: ${etaMinutes}`)
  }
  const rounded = Math.round(etaMinutes)
  return rounded === 0 ? 0 : rounded
}

export async function acceptAttempt(
  attemptId: string,
  actorUserId?: string | null
): Promise<EmergencyCase> {
  // Step 1: Pre-transaction read & validation (0 row locks held)
  const preRes = await pool.query(
    `SELECT da.id, da.emergency_id, da.ambulance_id, da.attempt_no, da.outcome, da.expires_at,
            e.case_code, e.pickup_lat, e.pickup_lng, e.type, e.severity, e.status as case_status,
            a.label as amb_label, a.driver_id, a.status as amb_status, a.lat as amb_lat, a.lng as amb_lng
     FROM dispatch_attempts da
     JOIN emergencies e ON da.emergency_id = e.id
     JOIN ambulances a ON da.ambulance_id = a.id
     WHERE da.id = $1`,
    [attemptId]
  )

  if (preRes.rows.length === 0) {
    throw notFound('Dispatch attempt')
  }

  const pre = preRes.rows[0]
  if (pre.outcome !== 'pending' || new Date(pre.expires_at) <= new Date()) {
    throw conflict('Offer has expired or was already answered.')
  }

  if (['cancelled', 'completed', 'assigned', 'en_route', 'reached_patient', 'heading_to_hospital', 'handed_over'].includes(pre.case_status)) {
    throw conflict(`Emergency case is no longer available for assignment (current status: ${pre.case_status}).`)
  }

  if (pre.amb_status !== 'available') {
    throw conflict(`Ambulance is not available (current status: ${pre.amb_status}).`)
  }

  // Step 2: Route A and Route B calculation outside transaction (0 database row locks held)
  const pickup = { lat: Number(pre.pickup_lat), lng: Number(pre.pickup_lng) }
  const ambLoc = (pre.amb_lat != null && pre.amb_lng != null)
    ? { lat: Number(pre.amb_lat), lng: Number(pre.amb_lng) }
    : pickup

  // Route B: Hospital recommendation & routing to hospital outside transaction
  const recResult = await recommendHospital({
    pickup,
    emergencyType: pre.type,
    severity: pre.severity,
  })

  const chosenHospital = recResult.recommended?.hospital
  const hospitalId = chosenHospital ? chosenHospital.id : null
  const hospitalLoc = chosenHospital
    ? { lat: chosenHospital.lat, lng: chosenHospital.lng }
    : pickup

  // Route A: Road routing from ambulance GPS to emergency pickup outside transaction
  const routingProvider = getRoutingProvider()
  let routeARes: RouteResult
  try {
    routeARes = await routingProvider.route(ambLoc, pickup)
  } catch (err) {
    logger.warn(
      { err, attemptId },
      'Routing provider failed for Route A; falling back to haversine',
    )
    const fallback = new HaversineProvider(true)
    routeARes = await fallback.route(ambLoc, pickup)
    routeARes.source = 'haversine_fallback'
  }

  const speedKmh = env.ROUTING_SPEED_KMH || 30

  const routeA: RouteSegment = {
    origin: ambLoc,
    destination: pickup,
    distanceKm: routeARes.distanceKm,
    durationMin: routeARes.durationMin,
    polyline: routeARes.geometry.map((g) => [g.lat, g.lng]),
    source: routeARes.source,
    isRoadRoute:
      routeARes.source !== 'haversine' &&
      routeARes.source !== 'haversine_fallback',
    assumptions: {
      averageSpeedKmh: speedKmh,
      liveTraffic: false,
      routingAlgorithm: routeARes.source,
    },
  }

  const routeB: RouteSegment = {
    origin: pickup,
    destination: hospitalLoc,
    distanceKm: recResult.distanceKm,
    durationMin: recResult.etaMinutes,
    polyline: recResult.geometry.map((g) => [g.lat, g.lng]),
    source: recResult.etaSource,
    isRoadRoute:
      recResult.etaSource !== 'haversine' &&
      recResult.etaSource !== 'haversine_fallback',
    assumptions: {
      averageSpeedKmh: speedKmh,
      liveTraffic: false,
      routingAlgorithm: recResult.etaSource,
    },
  }

  const routePolylineData = {
    routeA,
    routeB,
    geometry: routeARes.geometry,
    polyline: routeA.polyline,
  }

  const initialDistanceKm = routeA.distanceKm
  const initialEtaMinutes = normalizePersistedEtaMinutes(routeA.durationMin)
  const initialEtaSource = routeA.source

  const emergencyType = pre.type
  const severity = pre.severity
  let caseCode: string = pre.case_code
  let ambulanceId: string = pre.ambulance_id

  // Step 3: Transactional revalidation & commit under strict lock hierarchy:
  // Level 1: emergencies -> Level 2: dispatch_attempts -> Level 3: ambulances
  await withTransaction(async (client) => {
    // 1. Lock Level 1: emergencies FOR UPDATE
    const emgRes = await client.query(
      `SELECT id, case_code, status, assigned_ambulance_id, pickup_lat, pickup_lng, type, severity
       FROM emergencies
       WHERE id = $1
       FOR UPDATE`,
      [pre.emergency_id]
    )

    if (emgRes.rows.length === 0) {
      throw notFound('Emergency case')
    }

    const emg = emgRes.rows[0]
    if (['assigned', 'en_route', 'reached_patient', 'heading_to_hospital', 'handed_over', 'completed', 'cancelled'].includes(emg.status)) {
      throw conflict(`Emergency case is no longer available for assignment (current status: ${emg.status}).`)
    }

    // 2. Lock Level 2: dispatch_attempts FOR UPDATE
    const attemptRes = await client.query(
      `SELECT id, emergency_id, ambulance_id, attempt_no, outcome, expires_at
       FROM dispatch_attempts
       WHERE id = $1
       FOR UPDATE`,
      [attemptId]
    )

    if (attemptRes.rows.length === 0) {
      throw notFound('Dispatch attempt')
    }

    const attempt = attemptRes.rows[0]
    if (attempt.outcome !== 'pending' || new Date(attempt.expires_at) <= new Date()) {
      throw conflict('Offer has expired or was already answered.')
    }

    // 3. Lock Level 3: ambulances FOR UPDATE
    const ambRes = await client.query(
      `SELECT id, label, driver_id, status
       FROM ambulances
       WHERE id = $1
       FOR UPDATE`,
      [attempt.ambulance_id]
    )

    if (ambRes.rows.length === 0) {
      throw notFound('Ambulance')
    }

    const amb = ambRes.rows[0]
    if (amb.status !== 'available') {
      throw conflict(`Ambulance is not available (current status: ${amb.status}).`)
    }

    // 4. Authorization check: driver owns ambulance or actor is admin
    if (actorUserId && amb.driver_id && amb.driver_id !== actorUserId) {
      const userRes = await client.query('SELECT role FROM users WHERE id = $1', [actorUserId])
      const userRole = userRes.rows[0]?.role
      if (userRole !== 'admin') {
        throw forbidden('You are not authorized to accept this dispatch offer.')
      }
    }

    // 5. Mark attempt accepted
    await client.query(
      `UPDATE dispatch_attempts
       SET outcome = 'accepted', responded_at = now()
       WHERE id = $1`,
      [attemptId]
    )

    // 6. Mark ambulance busy
    await client.query(
      `UPDATE ambulances SET status = 'busy', updated_at = now() WHERE id = $1`,
      [amb.id]
    )

    // 7. Update emergency record with Route A as initial active route and Route B persisted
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
        amb.id,
        hospitalId,
        recResult.reason,
        initialEtaMinutes,
        JSON.stringify(routePolylineData),
        initialDistanceKm,
        initialEtaSource,
        emg.id,
      ]
    )

    // 8. Atomic state machine transition
    await changeStatus(
      client,
      emg.id,
      'assigned',
      { id: actorUserId || amb.driver_id, role: 'driver' },
      `Offer accepted by ambulance ${amb.label}`
    )

    caseCode = emg.case_code
    ambulanceId = amb.id
  })

  // Cancel in-memory timer
  cancelAttemptTimeout(attemptId)

  // POST-COMMIT EMITS
  emitToRoom(`driver:${ambulanceId}`, 'dispatch:accepted', {
    attemptId,
    caseId: caseCode,
    ambulanceId,
    driverId: actorUserId || undefined,
  })

  emitToRoom('role:admin', 'case:status', {
    caseId: caseCode,
    status: 'assigned',
    note: `Ambulance assigned to case ${caseCode}`,
    timestamp: new Date().toISOString(),
  })

  if (hospitalId) {
    emitToRoom(`hospital:${hospitalId}`, 'hospital:incoming', {
      hospitalId,
      caseId: caseCode,
      ambulanceId,
      etaMinutes: recResult.etaMinutes || 10,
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
  // Pre-transaction read to obtain IDs (0 row locks held)
  const preRes = await pool.query(
    `SELECT da.id, da.emergency_id, da.ambulance_id, da.outcome, e.case_code
     FROM dispatch_attempts da
     JOIN emergencies e ON da.emergency_id = e.id
     WHERE da.id = $1`,
    [attemptId]
  )

  if (preRes.rows.length === 0) {
    throw notFound('Dispatch attempt')
  }

  const { emergency_id, ambulance_id, case_code: preCaseCode } = preRes.rows[0]
  let caseCode: string = preCaseCode

  // Transaction with strict lock order:
  // Level 1: emergencies -> Level 2: dispatch_attempts -> Level 3: ambulances
  await withTransaction(async (client) => {
    // 1. Lock Level 1: emergencies FOR UPDATE
    const emgRes = await client.query(
      `SELECT id, case_code, status FROM emergencies WHERE id = $1 FOR UPDATE`,
      [emergency_id]
    )
    if (emgRes.rows.length === 0) throw notFound('Emergency case')
    caseCode = emgRes.rows[0].case_code

    // 2. Lock Level 2: dispatch_attempts FOR UPDATE
    const attemptRes = await client.query(
      `SELECT id, emergency_id, ambulance_id, outcome FROM dispatch_attempts WHERE id = $1 FOR UPDATE`,
      [attemptId]
    )
    if (attemptRes.rows.length === 0) throw notFound('Dispatch attempt')
    const attempt = attemptRes.rows[0]

    if (attempt.outcome !== 'pending') {
      throw conflict('Offer is no longer pending.')
    }

    // 3. Lock Level 3: ambulances FOR UPDATE
    const ambRes = await client.query(
      `SELECT id, driver_id, label FROM ambulances WHERE id = $1 FOR UPDATE`,
      [ambulance_id]
    )
    if (ambRes.rows.length === 0) throw notFound('Ambulance')
    const amb = ambRes.rows[0]

    // Driver authorization check
    if (actorUserId && amb.driver_id && amb.driver_id !== actorUserId) {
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
      [emergency_id, actorUserId || amb.driver_id, `Rejected by ambulance ${amb.label}: ${reason || 'No reason specified'}`]
    )
  })

  cancelAttemptTimeout(attemptId)

  emitToRoom(`driver:${ambulance_id}`, 'dispatch:rejected', {
    attemptId,
    caseId: caseCode,
    ambulanceId: ambulance_id,
    reason,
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
  // Pre-transaction read to obtain IDs (0 row locks held)
  const preRes = await pool.query(
    `SELECT da.id, da.emergency_id, da.ambulance_id, da.outcome, e.case_code
     FROM dispatch_attempts da
     JOIN emergencies e ON da.emergency_id = e.id
     WHERE da.id = $1`,
    [attemptId]
  )

  if (preRes.rows.length === 0) return

  const { emergency_id, ambulance_id, case_code: preCaseCode } = preRes.rows[0]
  let caseCode: string = preCaseCode

  // Transaction with strict lock order:
  // Level 1: emergencies -> Level 2: dispatch_attempts -> Level 3: ambulances
  await withTransaction(async (client) => {
    // 1. Lock Level 1: emergencies FOR UPDATE
    const emgRes = await client.query(
      `SELECT id, case_code, status FROM emergencies WHERE id = $1 FOR UPDATE`,
      [emergency_id]
    )
    if (emgRes.rows.length === 0) return
    caseCode = emgRes.rows[0].case_code

    // 2. Lock Level 2: dispatch_attempts FOR UPDATE
    const attemptRes = await client.query(
      `SELECT id, outcome FROM dispatch_attempts WHERE id = $1 FOR UPDATE`,
      [attemptId]
    )
    if (attemptRes.rows.length === 0) return
    const attempt = attemptRes.rows[0]
    if (attempt.outcome !== 'pending') return

    // 3. Lock Level 3: ambulances FOR UPDATE
    const ambRes = await client.query(
      `SELECT id, label FROM ambulances WHERE id = $1 FOR UPDATE`,
      [ambulance_id]
    )
    const ambLabel = ambRes.rows[0]?.label || 'Ambulance'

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
      [emergency_id, `Dispatch attempt for ambulance ${ambLabel} timed out with no response`]
    )
  })

  cancelAttemptTimeout(attemptId)

  if (caseCode) {
    emitToRoom(`driver:${ambulance_id}`, 'dispatch:timeout', {
      attemptId,
      caseId: caseCode,
      ambulanceId: ambulance_id,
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
