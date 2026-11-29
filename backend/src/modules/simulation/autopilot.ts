/**
 * Demo driver autopilot.
 *
 * The integrated AidFlow demo has a User website and a Control Room website but
 * no driver app. Without someone pressing "1" on the simulated driver call, every
 * dispatch offer times out and a case never progresses past "Contacting nearest
 * ambulance". The autopilot plays the role of the simulated ambulance crews:
 *
 * 1. Heartbeat: keeps the GPS timestamp of idle simulated ambulances fresh so the
 *    dispatch engine's LOCATION_STALE_SECONDS filter does not reject the whole fleet
 *    a couple of minutes after `db:reset`.
 * 2. Accept: shortly after an offer is made, the offered driver accepts it through
 *    the same DTMF path a real driver call uses (this runs hospital recommendation).
 * 3. Journey: drives the ambulance to the patient along a routed path, then to the
 *    recommended hospital, moving the case through every status up to "completed"
 *    and releasing the ambulance at the end.
 *
 * Only active when SIMULATION_ENABLED and DEMO_AUTOPILOT are true and NODE_ENV is
 * not "test". Everything is simulated demo data.
 */
import { pool, withTransaction } from '../../db/pool'
import { env } from '../../config/env'
import { logger } from '../../utils/logger'
import { emitToRoom } from '../../realtime/events'
import { changeStatus } from '../emergencies/stateMachine'
import { updateLocation } from '../ambulances/ambulances.service'
import { getRoutingProvider } from '../routing/router'
import { acceptAttempt } from '../dispatch/service'
import { onDispatchOffered, type DispatchOffer } from '../dispatch/engine'
import { handleDriverDtmf } from '../telephony/service'
import type { CaseStatus, LatLng } from '../../types/contract'

const HEARTBEAT_MS = 30_000
const STEP_MS = 1_500
const MIN_STEPS_PER_LEG = 12
const MAX_STEPS_PER_LEG = 30

let heartbeatTimer: NodeJS.Timeout | null = null
const activeJourneys = new Set<string>()

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())

export function isAutopilotEnabled(): boolean {
  return env.SIMULATION_ENABLED && env.DEMO_AUTOPILOT && env.NODE_ENV !== 'test'
}

/** Refresh the GPS timestamp of idle simulated ambulances so they stay dispatchable without overwriting driver portal GPS. */
export async function refreshIdleFleet(): Promise<number> {
  let res
  try {
    res = await pool.query(
      `UPDATE ambulances SET last_location_at = now()
       WHERE is_test = TRUE
         AND status = 'available'
         AND (telemetry_source IS NULL OR telemetry_source != 'driver_portal_gps')
         AND lat IS NOT NULL AND lng IS NOT NULL`,
    )
  } catch (err: any) {
    if (err.code === '42703') {
      res = await pool.query(
        `UPDATE ambulances SET last_location_at = now()
         WHERE is_test = TRUE AND status = 'available' AND lat IS NOT NULL AND lng IS NOT NULL`,
      )
    } else {
      throw err
    }
  }
  return res.rowCount ?? 0
}

/**
 * Resample a polyline to between MIN_STEPS_PER_LEG and `max` points (keeping first
 * and last), so every leg is watchable on the tracking map: long routes are thinned
 * and very short ones are interpolated instead of finishing instantly.
 */
export function downsample(points: LatLng[], max = MAX_STEPS_PER_LEG): LatLng[] {
  if (points.length === 0) return points
  const target = Math.max(MIN_STEPS_PER_LEG, Math.min(max, points.length))
  if (points.length === 1) return Array.from({ length: target }, () => ({ ...points[0] }))
  const out: LatLng[] = []
  for (let i = 0; i < target; i++) {
    const pos = (i * (points.length - 1)) / (target - 1)
    const lo = Math.floor(pos)
    const hi = Math.min(points.length - 1, lo + 1)
    const f = pos - lo
    out.push({
      lat: points[lo].lat + (points[hi].lat - points[lo].lat) * f,
      lng: points[lo].lng + (points[hi].lng - points[lo].lng) * f,
    })
  }
  return out
}

function straightLine(from: LatLng, to: LatLng, steps = MIN_STEPS_PER_LEG): LatLng[] {
  return Array.from({ length: steps + 1 }, (_, i) => ({
    lat: from.lat + ((to.lat - from.lat) * i) / steps,
    lng: from.lng + ((to.lng - from.lng) * i) / steps,
  }))
}

function validPolyline(value: unknown): value is LatLng[] {
  return Array.isArray(value) && value.length >= 2 &&
    value.every((p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)))
}

async function legPath(from: LatLng, to: LatLng): Promise<LatLng[]> {
  try {
    const route = await getRoutingProvider().route(from, to)
    if (validPolyline(route.geometry)) return downsample(route.geometry.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) })))
  } catch (err) {
    logger.debug({ err }, 'Autopilot routing failed; using straight line')
  }
  return straightLine(from, to)
}

async function driveAlong(ambulanceId: string, path: LatLng[]): Promise<void> {
  const seqRes = await pool.query('SELECT last_location_seq FROM ambulances WHERE id = $1', [ambulanceId])
  let seq = Number(seqRes.rows[0]?.last_location_seq ?? 0)
  for (let i = 0; i < path.length; i++) {
    const point = path[i]
    const next = path[i + 1] ?? point
    const heading = Math.round((Math.atan2(next.lng - point.lng, next.lat - point.lat) * 180) / Math.PI + 360) % 360
    seq += 1
    try {
      await updateLocation({ ambulanceId, lat: point.lat, lng: point.lng, timestamp: new Date(), heading, speed: 40, seq, simulated: true })
    } catch (err) {
      logger.warn({ err, ambulanceId }, 'Autopilot location update failed')
    }
    await sleep(STEP_MS)
  }
}

/** Load the case and stop if it was cancelled/completed by someone else meanwhile. */
async function currentStatus(caseCode: string): Promise<CaseStatus | null> {
  const res = await pool.query('SELECT status FROM emergencies WHERE case_code = $1', [caseCode])
  return (res.rows[0]?.status as CaseStatus) ?? null
}

async function advance(caseCode: string, from: CaseStatus, to: CaseStatus, note: string): Promise<boolean> {
  const moved = await withTransaction(async (client) => {
    const res = await client.query('SELECT id, status, assigned_ambulance_id FROM emergencies WHERE case_code = $1 FOR UPDATE', [caseCode])
    const row = res.rows[0]
    if (!row || row.status !== from) return false
    await changeStatus(client, row.id, to, { id: null, role: 'admin' }, note)
    if (to === 'completed' && row.assigned_ambulance_id) {
      await client.query("UPDATE ambulances SET status = 'available', updated_at = now() WHERE id = $1", [row.assigned_ambulance_id])
    }
    return true
  })
  if (moved) {
    const payload = { caseId: caseCode, status: to, note, timestamp: new Date().toISOString() }
    emitToRoom('role:admin', 'case:status', payload)
    emitToRoom(`case:${caseCode}`, 'case:status', payload)
  }
  return moved
}

async function runJourney(caseCode: string): Promise<void> {
  if (activeJourneys.has(caseCode)) return
  activeJourneys.add(caseCode)
  try {
    const res = await pool.query(
      `SELECT e.pickup_lat, e.pickup_lng, e.route_polyline, e.assigned_ambulance_id,
              a.lat AS amb_lat, a.lng AS amb_lng, a.label, h.lat AS h_lat, h.lng AS h_lng, h.name AS hospital_name
       FROM emergencies e
       JOIN ambulances a ON a.id = e.assigned_ambulance_id
       LEFT JOIN hospitals h ON h.id = e.hospital_id
       WHERE e.case_code = $1`,
      [caseCode],
    )
    const row = res.rows[0]
    if (!row) return
    const ambulanceId: string = row.assigned_ambulance_id
    const pickup = { lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) }
    const start = row.amb_lat != null ? { lat: Number(row.amb_lat), lng: Number(row.amb_lng) } : pickup

    await sleep(2_000)
    if (!(await advance(caseCode, 'assigned', 'en_route', `Ambulance ${row.label} is on the way (simulated crew)`))) return
    await driveAlong(ambulanceId, await legPath(start, pickup))

    if (!(await advance(caseCode, 'en_route', 'reached_patient', 'Ambulance reached the patient (simulated crew)'))) return
    await sleep(5_000)

    if (!(await advance(caseCode, 'reached_patient', 'heading_to_hospital',
      `Patient on board, heading to ${row.hospital_name ?? 'the recommended hospital'}`))) return
    let bPoints: LatLng[] = []
    let polyData = row.route_polyline
    if (typeof polyData === 'string') {
      try {
        polyData = JSON.parse(polyData)
      } catch {
        polyData = null
      }
    }

    if (
      polyData?.routeB?.polyline &&
      Array.isArray(polyData.routeB.polyline) &&
      polyData.routeB.polyline.length >= 2
    ) {
      bPoints = polyData.routeB.polyline.map((p: any) =>
        Array.isArray(p)
          ? { lat: Number(p[0]), lng: Number(p[1]) }
          : { lat: Number(p.lat), lng: Number(p.lng) },
      )
    } else if (validPolyline(polyData)) {
      bPoints = (polyData as LatLng[]).map((p) => ({
        lat: Number(p.lat),
        lng: Number(p.lng),
      }))
    } else if (row.h_lat != null) {
      bPoints = straightLine(pickup, {
        lat: Number(row.h_lat),
        lng: Number(row.h_lng),
      })
    }
    const toHospital = bPoints.length ? downsample(bPoints) : []
    if (toHospital.length) await driveAlong(ambulanceId, toHospital)

    if (!(await advance(caseCode, 'heading_to_hospital', 'handed_over', 'Patient handed over to the hospital team'))) return
    await sleep(5_000)
    await advance(caseCode, 'handed_over', 'completed', 'Demo case completed; ambulance released')
  } catch (err) {
    logger.error({ err, caseCode }, 'Autopilot journey failed')
  } finally {
    activeJourneys.delete(caseCode)
  }
}

async function autoAccept(offer: DispatchOffer): Promise<void> {
  await sleep(env.DEMO_AUTOPILOT_ACCEPT_MS)
  if ((await currentStatus(offer.caseCode)) !== 'offered') return
  try {
    const call = await pool.query(
      `SELECT id FROM call_sessions WHERE dispatch_attempt_id = $1 AND status IN ('ringing', 'in_progress')`,
      [offer.attemptId],
    )
    if (call.rows[0] && offer.driverId) {
      await handleDriverDtmf(call.rows[0].id, '1', offer.driverId)
    } else {
      await acceptAttempt(offer.attemptId, offer.driverId)
    }
    logger.info({ caseCode: offer.caseCode }, 'Simulated crew accepted dispatch offer')
  } catch (err) {
    // The offer may have expired or been cancelled meanwhile; the engine handles that.
    logger.warn({ err: (err as Error).message, caseCode: offer.caseCode }, 'Simulated crew could not accept offer')
    return
  }
  void runJourney(offer.caseCode)
}

export function startAutopilot(): void {
  if (!isAutopilotEnabled() || heartbeatTimer) return
  const beat = () => refreshIdleFleet().catch((err) => logger.error({ err }, 'Autopilot heartbeat failed'))
  void beat()
  heartbeatTimer = setInterval(beat, HEARTBEAT_MS)
  heartbeatTimer.unref()
  onDispatchOffered((offer) => { void autoAccept(offer) })
  logger.info('Demo driver autopilot started (simulated crews accept offers and complete journeys)')
}

export function stopAutopilot(): void {
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  heartbeatTimer = null
}
