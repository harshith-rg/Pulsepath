import type { PoolClient } from 'pg'
import { pool } from '../../db/pool'
import { env } from '../../config/env'
import { getRoutingProvider } from '../routing/router'
import { calculateGreatCircleKm } from '../routing/providers/haversine'
import type { LatLng } from '../routing/types'

export interface CandidateAmbulance {
  id: string
  label: string
  vehicle_number: string
  driver_id: string | null
  status: string
  lat: number
  lng: number
  last_location_at: Date
  is_test: boolean
  distanceKm?: number
  etaMinutes?: number
}

/**
 * Finds eligible ambulances and ranks them by estimated road travel time to the emergency pickup location.
 *
 * Eligibility Criteria:
 * 1. Status is 'available'
 * 2. Has valid spatial coordinates
 * 3. Telemetry updated within LOCATION_STALE_SECONDS (default 120s)
 * 4. Within DISPATCH_RADIUS_KM (default 50 km)
 * 5. Not already attempted for this emergency case (or resets on retry rounds)
 *
 * Ranking Criteria:
 * 1. Shortest Haversine distance (km) to the emergency
 * 2. Tie-break: shortest estimated road ETA (minutes)
 * 3. Tie-break: alphabetical ambulance label
 */
export async function rankCandidateAmbulances(
  client: PoolClient | null,
  emergencyId: string,
  pickup: LatLng,
  allowPreviousAttempts = false
): Promise<CandidateAmbulance[]> {
  const db = client || pool
  const staleSeconds = env.LOCATION_STALE_SECONDS || 120
  const maxRadiusKm = env.DISPATCH_RADIUS_KM || 50

  const query = `
    SELECT a.id, a.label, a.vehicle_number, a.driver_id, a.status,
           a.lat, a.lng, a.last_location_at, a.is_test
    FROM ambulances a
    WHERE a.status = 'available'
      AND a.lat IS NOT NULL
      AND a.lng IS NOT NULL
      AND (
        a.last_location_at >= now() - ($1 || ' seconds')::interval
        OR ($4::boolean = TRUE AND a.is_test = TRUE)
      )
      AND ($2::boolean = TRUE OR a.id NOT IN (
        SELECT ambulance_id FROM dispatch_attempts WHERE emergency_id = $3
      ))
  `

  let res = await db.query(query, [staleSeconds, allowPreviousAttempts, emergencyId, Boolean(env.SIMULATION_ENABLED)])

  // Demo fleet fallback: if no available units were found, release any idle
  // demo ambulances not serving an active case; if still empty, create a
  // virtual demo unit near the pickup point.
  if (res.rows.length === 0 && env.SIMULATION_ENABLED) {
    await db.query(
      `UPDATE ambulances a SET status = 'available', updated_at = now()
       WHERE a.is_test = TRUE
         AND a.status <> 'available'
         AND a.lat IS NOT NULL AND a.lng IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM emergencies e
           WHERE e.assigned_ambulance_id = a.id
             AND e.status IN ('assigned', 'en_route', 'reached_patient', 'heading_to_hospital')
         )`
    )

    res = await db.query(
      `SELECT a.id, a.label, a.vehicle_number, a.driver_id, a.status,
              a.lat, a.lng, a.last_location_at, a.is_test
       FROM ambulances a
       WHERE a.status = 'available'
         AND a.lat IS NOT NULL AND a.lng IS NOT NULL
         AND ($1::boolean = TRUE OR a.id NOT IN (
           SELECT ambulance_id FROM dispatch_attempts WHERE emergency_id = $2
         ))
       ORDER BY a.label ASC`,
      [allowPreviousAttempts, emergencyId]
    )

    if (res.rows.length === 0) {
      const virtual = await db.query(
        `INSERT INTO ambulances
           (label, vehicle_number, driver_id, status, lat, lng, last_location_at, is_test)
         VALUES (
           'AMB-SIM-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)),
           'DEMO-SIM-' || upper(replace(gen_random_uuid()::text, '-', '')),
           NULL,
           'available',
           $1 + ((random() - 0.5) * 0.02),
           $2 + ((random() - 0.5) * 0.02),
           now(),
           TRUE
         )
         RETURNING id, label, vehicle_number, driver_id, status, lat, lng, last_location_at, is_test`,
        [pickup.lat, pickup.lng]
      )
      res = virtual
    }
  }

  // In simulation mode, always populate a full five-ambulance request batch.
  // Real deployments keep the strict live-availability rules above; this fallback
  // only creates clearly marked simulated fleet entries when the demo fleet is short.
  if (env.SIMULATION_ENABLED && res.rows.length < 5) {
    const missing = 5 - res.rows.length
    for (let index = 0; index < missing; index += 1) {
      const angle = (index / Math.max(1, missing)) * Math.PI * 2
      const radiusDeg = 0.015 + index * 0.004
      const latOffset = Math.cos(angle) * radiusDeg
      const lngOffset = Math.sin(angle) * radiusDeg
      const virtual = await db.query(
        `INSERT INTO ambulances
           (label, vehicle_number, driver_id, status, lat, lng, last_location_at, is_test)
         VALUES (
           'AMB-SIM-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)),
           'DEMO-SIM-' || upper(replace(gen_random_uuid()::text, '-', '')),
           NULL, 'available',
           $1,
           $2, now(), TRUE
         )
         RETURNING id, label, vehicle_number, driver_id, status, lat, lng, last_location_at, is_test`,
        [pickup.lat + latOffset, pickup.lng + lngOffset]
      )
      res.rows.push(...virtual.rows)
    }
  }

  const candidates: CandidateAmbulance[] = res.rows.map((r) => ({
    ...r,
    lat: Number(r.lat),
    lng: Number(r.lng),
  }))

  if (candidates.length === 0) return []

  // Filter by spatial radius and pre-sort by Haversine distance so we only
  // compute road routes for the closest shortlist (keeps ranking fast even
  // with hundreds of fleet units).
  const shortlist = candidates
    .map((amb) => ({
      amb,
      gcDist: calculateGreatCircleKm({ lat: amb.lat, lng: amb.lng }, pickup),
    }))
    .filter(({ gcDist }) => gcDist <= maxRadiusKm || env.SIMULATION_ENABLED)
    .sort((a, b) => a.gcDist - b.gcDist || a.amb.label.localeCompare(b.amb.label))
    .slice(0, 10)

  const routing = getRoutingProvider()
  const scored: CandidateAmbulance[] = []

  for (const { amb, gcDist } of shortlist) {
    const route = await routing.route({ lat: amb.lat, lng: amb.lng }, pickup)
    amb.distanceKm = gcDist
    amb.etaMinutes = route.durationMin
    scored.push(amb)
  }

  // Nearest first by Haversine; road ETA breaks distance ties.
  scored.sort((a, b) => {
    if ((a.distanceKm ?? Infinity) !== (b.distanceKm ?? Infinity)) {
      return (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)
    }
    if ((a.etaMinutes ?? Infinity) !== (b.etaMinutes ?? Infinity)) {
      return (a.etaMinutes ?? Infinity) - (b.etaMinutes ?? Infinity)
    }
    return a.label.localeCompare(b.label)
  })

  return scored
}
