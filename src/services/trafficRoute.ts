/**
 * Real-life road route + traffic for the dispatch map.
 *
 * Providers (first one with a key wins):
 *   1. Google Routes API  (VITE_GOOGLE_MAPS_API_KEY, "Routes API" enabled)
 *      -> traffic-aware route, per-segment NORMAL / SLOW / TRAFFIC_JAM readings.
 *   2. TomTom Routing API (VITE_TOMTOM_API_KEY)
 *      -> traffic-aware route, per-section delay magnitude.
 * With no key, or when a provider fails, this returns null and the caller falls
 * back to the Dijkstra route on OpenStreetMap with the modelled traffic profile.
 */
import { GOOGLE_MAPS_KEY, TOMTOM_KEY, type TrafficSource } from './traffic'

export type LatLngTuple = [number, number]
export interface LatLng { lat: number; lng: number }
export interface TrafficSegment { points: LatLngTuple[]; level: number }

export interface RealTrafficRoute {
  source: Extract<TrafficSource, 'google-routes' | 'tomtom-routing'>
  points: LatLngTuple[]
  /** consecutive pieces of the route; level 0 = no delay, ~0.45 = slow (yellow), ~0.9 = jam (red) */
  segments: TrafficSegment[]
  distanceKm: number
  /** travel time with live traffic, minutes */
  etaMin: number
  /** travel time on an empty road, minutes */
  freeFlowMin: number
  fetchedAt: number
}

export const realTrafficConfigured = () => Boolean(GOOGLE_MAPS_KEY || TOMTOM_KEY)

/** Google encoded-polyline decoder (precision 1e5). */
export function decodePolyline(encoded: string): LatLngTuple[] {
  const out: LatLngTuple[] = []
  let index = 0, lat = 0, lng = 0
  while (index < encoded.length) {
    for (const axis of [0, 1]) {
      let result = 0, shift = 0, b: number
      do {
        b = encoded.charCodeAt(index++) - 63
        result |= (b & 0x1f) << shift
        shift += 5
      } while (b >= 0x20)
      const delta = result & 1 ? ~(result >> 1) : result >> 1
      if (axis === 0) lat += delta; else lng += delta
    }
    out.push([lat / 1e5, lng / 1e5])
  }
  return out
}

/** Cut a polyline into runs by a per-point-pair level function. */
function buildSegments(points: LatLngTuple[], levelOfEdge: (i: number) => number): TrafficSegment[] {
  const segs: TrafficSegment[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const level = levelOfEdge(i)
    const last = segs[segs.length - 1]
    if (last && last.level === level) last.points.push(points[i + 1])
    else segs.push({ points: [points[i], points[i + 1]], level })
  }
  return segs
}

const durationSeconds = (v: unknown): number => {
  const n = parseFloat(String(v ?? '0').replace('s', ''))
  return Number.isFinite(n) ? n : 0
}

/* ----------------------------- Google Routes API ----------------------------- */

const GOOGLE_LEVEL: Record<string, number> = { NORMAL: 0, SLOW: 0.45, TRAFFIC_JAM: 0.9 }

async function googleRoute(from: LatLng, to: LatLng, signal?: AbortSignal): Promise<RealTrafficRoute> {
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': GOOGLE_MAPS_KEY,
      'X-Goog-FieldMask': 'routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.travelAdvisory.speedReadingIntervals',
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
      destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
      extraComputations: ['TRAFFIC_ON_POLYLINE'],
      units: 'METRIC',
    }),
  })
  if (!res.ok) {
    let detail = ''
    try { detail = ((await res.json()) as { error?: { message?: string } }).error?.message || '' } catch { /* ignore */ }
    throw new Error(`Google Routes API ${res.status}${detail ? `: ${detail}` : ''}`)
  }
  const json = (await res.json()) as {
    routes?: Array<{
      duration?: string; staticDuration?: string; distanceMeters?: number
      polyline?: { encodedPolyline?: string }
      travelAdvisory?: { speedReadingIntervals?: Array<{ startPolylinePointIndex?: number; endPolylinePointIndex?: number; speed?: string }> }
    }>
  }
  const r = json.routes?.[0]
  if (!r?.polyline?.encodedPolyline) throw new Error('Google Routes API returned no route')
  const points = decodePolyline(r.polyline.encodedPolyline)
  // intervals are [start, end) over polyline points; missing start = 0; gaps = NORMAL
  const edgeLevel = new Float64Array(Math.max(0, points.length - 1))
  for (const it of r.travelAdvisory?.speedReadingIntervals || []) {
    const lvl = GOOGLE_LEVEL[it.speed || 'NORMAL'] ?? 0
    const a = it.startPolylinePointIndex ?? 0
    const b = Math.min(it.endPolylinePointIndex ?? points.length - 1, points.length - 1)
    for (let i = a; i < b; i++) edgeLevel[i] = lvl
  }
  return {
    source: 'google-routes',
    points,
    segments: buildSegments(points, (i) => edgeLevel[i]),
    distanceKm: Math.round(((r.distanceMeters ?? 0) / 1000) * 100) / 100,
    etaMin: Math.max(1, Math.round(durationSeconds(r.duration) / 60)),
    freeFlowMin: Math.max(1, Math.round(durationSeconds(r.staticDuration || r.duration) / 60)),
    fetchedAt: Date.now(),
  }
}

/* ------------------------------ TomTom Routing ------------------------------ */

// magnitudeOfDelay: 0 unknown, 1 minor, 2 moderate, 3 major, 4 undefined/closure
const TOMTOM_LEVEL = [0, 0.4, 0.5, 0.88, 0.95]

async function tomtomRoute(from: LatLng, to: LatLng, signal?: AbortSignal): Promise<RealTrafficRoute> {
  const loc = `${from.lat},${from.lng}:${to.lat},${to.lng}`
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${loc}/json?key=${encodeURIComponent(TOMTOM_KEY)}` +
    '&traffic=true&travelMode=car&routeType=fastest&computeTravelTimeFor=all&sectionType=traffic'
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`TomTom Routing API ${res.status}`)
  const json = (await res.json()) as {
    routes?: Array<{
      summary?: { lengthInMeters?: number; travelTimeInSeconds?: number; noTrafficTravelTimeInSeconds?: number }
      legs?: Array<{ points?: Array<{ latitude: number; longitude: number }> }>
      sections?: Array<{ startPointIndex: number; endPointIndex: number; sectionType?: string; magnitudeOfDelay?: number; simpleCategory?: string }>
    }>
  }
  const r = json.routes?.[0]
  const points: LatLngTuple[] = (r?.legs || []).flatMap((l) => (l.points || []).map((p) => [p.latitude, p.longitude] as LatLngTuple))
  if (!r || points.length < 2) throw new Error('TomTom returned no route')
  const edgeLevel = new Float64Array(points.length - 1)
  for (const s of r.sections || []) {
    if (s.sectionType && s.sectionType !== 'TRAFFIC') continue
    const lvl = TOMTOM_LEVEL[Math.min(4, Math.max(0, s.magnitudeOfDelay ?? 1))] || 0
    for (let i = s.startPointIndex; i < Math.min(s.endPointIndex, points.length - 1); i++) edgeLevel[i] = Math.max(edgeLevel[i], lvl)
  }
  const eta = r.summary?.travelTimeInSeconds ?? 0
  return {
    source: 'tomtom-routing',
    points,
    segments: buildSegments(points, (i) => edgeLevel[i]),
    distanceKm: Math.round(((r.summary?.lengthInMeters ?? 0) / 1000) * 100) / 100,
    etaMin: Math.max(1, Math.round(eta / 60)),
    freeFlowMin: Math.max(1, Math.round((r.summary?.noTrafficTravelTimeInSeconds ?? eta) / 60)),
    fetchedAt: Date.now(),
  }
}

/* ---------------------------------- cache ---------------------------------- */

const TTL_MS = 2 * 60 * 1000 // live traffic changes quickly; reuse for 2 minutes
const cache = new Map<string, { at: number; route: RealTrafficRoute }>()
const pending = new Map<string, Promise<RealTrafficRoute | null>>()
const key = (a: LatLng, b: LatLng) => `${a.lat.toFixed(4)},${a.lng.toFixed(4)}|${b.lat.toFixed(4)},${b.lng.toFixed(4)}`

export function getCachedRealRoute(a: LatLng, b: LatLng): RealTrafficRoute | undefined {
  const hit = cache.get(key(a, b))
  return hit && Date.now() - hit.at < TTL_MS ? hit.route : undefined
}

let lastProviderError = ''
export const realRouteLastError = () => lastProviderError

/**
 * Traffic-aware road route from a live provider, or null when no provider is
 * configured / reachable (the reason is available from realRouteLastError()).
 */
export async function fetchRealTrafficRoute(from: LatLng, to: LatLng, signal?: AbortSignal): Promise<RealTrafficRoute | null> {
  if (!realTrafficConfigured()) { lastProviderError = ''; return null }
  const k = key(from, to)
  const hit = getCachedRealRoute(from, to)
  if (hit) return hit
  const inflight = pending.get(k)
  if (inflight) return inflight
  const task = (async () => {
    const attempts: Array<() => Promise<RealTrafficRoute>> = []
    if (GOOGLE_MAPS_KEY) attempts.push(() => googleRoute(from, to, signal))
    if (TOMTOM_KEY) attempts.push(() => tomtomRoute(from, to, signal))
    const errors: string[] = []
    for (const run of attempts) {
      try {
        const route = await run()
        cache.set(k, { at: Date.now(), route })
        lastProviderError = ''
        return route
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') throw e
        errors.push(e instanceof Error ? e.message : String(e))
      }
    }
    lastProviderError = errors.join(' · ')
    return null
  })()
  pending.set(k, task)
  try { return await task } finally { pending.delete(k) }
}
