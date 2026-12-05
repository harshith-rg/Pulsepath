import { dijkstra } from './dijkstra'
import { loadRoadGraph, nearestNodes, haversineM, HIGHWAY_CLASSES, type RoadGraph } from './roadGraph'
import { fetchRealTrafficRoute, getCachedRealRoute, realRouteLastError, type RealTrafficRoute } from './trafficRoute'
import {
  AMBULANCE_SPEED_BOOST, AMBULANCE_TRAFFIC_SHARE, freeFlowKmh, modelledLevel, timeFactor,
  GOOGLE_MAPS_KEY, TOMTOM_KEY, type TrafficSource,
} from './traffic'

export type LatLngTuple = [number, number]
export interface LatLng { lat: number; lng: number }

export interface RouteSegment { points: LatLngTuple[]; level: number }

export interface DispatchRoute {
  criterion: 'shortest' | 'fastest'
  points: LatLngTuple[]
  segments: RouteSegment[]
  distanceKm: number
  etaMin: number
  /** nodes Dijkstra settled before reaching the target */
  nodesExpanded: number
  computeMs: number
}

export interface DispatchRouteResult {
  shortest: DispatchRoute
  fastest: DispatchRoute
  /** true when both criteria picked the same road sequence */
  samePath: boolean
  graphNodes: number
  graphEdges: number
  trafficSource: TrafficSource
  computedAt: number
  snapStartM: number
  snapEndM: number
  /** set when a live provider (Google Routes / TomTom) supplied the displayed route and ETA */
  realTraffic?: { source: TrafficSource; etaMin: number; freeFlowMin: number; delayMin: number }
  /** why live traffic was not used although a key is configured */
  realTrafficError?: string
}

export const LAST_MILE_SPEED_KMH = 20
const classKmh = HIGHWAY_CLASSES.map((c) => freeFlowKmh(c))
const LAST_MILE_KMH = 20

function trafficSourceForWeights(): TrafficSource {
  // Routing weights always use the modelled profile (provider tiles are images,
  // not queryable data in the browser); the label says what is drawn on the map.
  if (GOOGLE_MAPS_KEY) return 'google-live'
  if (TOMTOM_KEY) return 'tomtom-live'
  return 'modelled'
}

function buildRoute(
  g: RoadGraph, criterion: 'shortest' | 'fastest', from: LatLng, to: LatLng,
  startNode: number, endNode: number, snapStartM: number, snapEndM: number,
  edgeLevel: Float32Array, edgeSeconds: Float32Array,
): DispatchRoute | null {
  const t0 = performance.now()
  const cost = criterion === 'shortest' ? (e: number) => g.edgeLenM[e] : (e: number) => edgeSeconds[e]
  const res = dijkstra(g, startNode, endNode, cost)
  if (!res.reachable) return null

  const points: LatLngTuple[] = [[from.lat, from.lng]]
  const segments: RouteSegment[] = []
  const pushSeg = (a: LatLngTuple, b: LatLngTuple, level: number) => {
    const last = segments[segments.length - 1]
    if (last && Math.abs(last.level - level) < 0.12) last.points.push(b)
    else segments.push({ points: [a, b], level })
  }
  const n0: LatLngTuple = [g.nodeLat[res.nodes[0]], g.nodeLng[res.nodes[0]]]
  points.push(n0)
  pushSeg(points[0], n0, 0.05)
  let lengthM = snapStartM + snapEndM
  let seconds = (snapStartM + snapEndM) / 1000 / LAST_MILE_KMH * 3600
  for (let i = 0; i < res.edges.length; i++) {
    const e = res.edges[i]
    const nxt = res.nodes[i + 1]
    const prevPt = points[points.length - 1]
    const p: LatLngTuple = [g.nodeLat[nxt], g.nodeLng[nxt]]
    points.push(p)
    pushSeg(prevPt, p, edgeLevel[e])
    lengthM += g.edgeLenM[e]
    seconds += edgeSeconds[e]
  }
  const end: LatLngTuple = [to.lat, to.lng]
  pushSeg(points[points.length - 1], end, 0.05)
  points.push(end)

  return {
    criterion, points, segments,
    distanceKm: Math.round(lengthM / 10) / 100,
    etaMin: Math.max(1, Math.round(seconds / 60)),
    nodesExpanded: res.nodesExpanded,
    computeMs: Math.round((performance.now() - t0) * 10) / 10,
  }
}

/** Pure routing step on an already-loaded graph (exported for tests). */
/** Per-edge modelled congestion level and ambulance travel seconds for a moment in time. */
export function edgeWeights(g: RoadGraph, when: Date = new Date()): { edgeLevel: Float32Array; edgeSeconds: Float32Array } {
  const m = g.adjTo.length
  const edgeLevel = new Float32Array(m)
  const edgeSeconds = new Float32Array(m)
  for (let e = 0; e < m; e++) {
    const hw = HIGHWAY_CLASSES[g.edgeClass[e]]
    const level = modelledLevel(g.edgeMidLat[e], g.edgeMidLng[e], hw, when)
    edgeLevel[e] = level
    const ambulanceFactor = 1 + (timeFactor(level) - 1) * AMBULANCE_TRAFFIC_SHARE
    const kmh = classKmh[g.edgeClass[e]] * AMBULANCE_SPEED_BOOST
    edgeSeconds[e] = (g.edgeLenM[e] / 1000 / kmh) * 3600 * ambulanceFactor
  }
  return { edgeLevel, edgeSeconds }
}

/** Pure routing step on an already-loaded graph (exported for tests). */
export function routeOnGraph(g: RoadGraph, from: LatLng, to: LatLng, when: Date = new Date()): DispatchRouteResult {
  const m = g.adjTo.length
  const { edgeLevel, edgeSeconds } = edgeWeights(g, when)

  const starts = nearestNodes(g, from.lat, from.lng, 4)
  const ends = nearestNodes(g, to.lat, to.lng, 4)
  if (!starts.length || !ends.length) throw new Error('No road found near the ambulance or the emergency')

  for (const s of starts) {
    for (const t of ends) {
      const shortest = buildRoute(g, 'shortest', from, to, s.node, t.node, s.distM, t.distM, edgeLevel, edgeSeconds)
      if (!shortest) continue
      const fastest = buildRoute(g, 'fastest', from, to, s.node, t.node, s.distM, t.distM, edgeLevel, edgeSeconds)
      if (!fastest) continue
      // Shortest path's ETA must also reflect traffic: recompute on the same weights.
      const samePath = shortest.points.length === fastest.points.length &&
        shortest.points.every((p, i) => p[0] === fastest.points[i][0] && p[1] === fastest.points[i][1])
      return {
        shortest, fastest, samePath, graphNodes: g.n, graphEdges: m,
        trafficSource: trafficSourceForWeights(), computedAt: when.getTime(),
        snapStartM: Math.round(s.distM), snapEndM: Math.round(t.distM),
      }
    }
  }
  throw new Error('No connected road path between the ambulance and the emergency')
}

/**
 * ETA of the shortest-distance path under current traffic. `buildRoute` already
 * sums edge seconds for whichever path it found, so for "shortest" this is the
 * time that path would really take; it is >= the fastest path's ETA by definition.
 */

const routeCache = new Map<string, DispatchRouteResult>()
const routePending = new Map<string, Promise<DispatchRouteResult>>()
const keyFor = (a: LatLng, b: LatLng) => {
  const bucket = Math.floor(Date.now() / (10 * 60 * 1000)) // traffic profile refreshed every 10 min
  return `${a.lat.toFixed(4)},${a.lng.toFixed(4)}|${b.lat.toFixed(4)},${b.lng.toFixed(4)}|${bucket}`
}

export function getCachedDispatchRoute(a: LatLng, b: LatLng): DispatchRouteResult | undefined {
  const hit = routeCache.get(keyFor(a, b))
  if (hit?.realTraffic && !getCachedRealRoute(a, b)) return undefined // live data expired -> recompute
  return hit
}

function mergeRealTraffic(base: DispatchRouteResult, real: RealTrafficRoute): DispatchRouteResult {
  const fastest: DispatchRoute = {
    criterion: 'fastest', points: real.points, segments: real.segments,
    distanceKm: real.distanceKm, etaMin: real.etaMin,
    nodesExpanded: base.fastest.nodesExpanded, computeMs: base.fastest.computeMs,
  }
  return {
    ...base,
    fastest,
    samePath: Math.abs(base.shortest.distanceKm - real.distanceKm) < 0.15,
    trafficSource: real.source,
    realTraffic: { source: real.source, etaMin: real.etaMin, freeFlowMin: real.freeFlowMin, delayMin: Math.max(0, real.etaMin - real.freeFlowMin) },
  }
}

function realOnly(real: RealTrafficRoute, from: LatLng, to: LatLng): DispatchRouteResult {
  const route: DispatchRoute = {
    criterion: 'fastest', points: real.points, segments: real.segments,
    distanceKm: real.distanceKm, etaMin: real.etaMin, nodesExpanded: 0, computeMs: 0,
  }
  void from; void to
  return {
    shortest: { ...route, criterion: 'shortest' }, fastest: route, samePath: true,
    graphNodes: 0, graphEdges: 0, trafficSource: real.source, computedAt: real.fetchedAt, snapStartM: 0, snapEndM: 0,
    realTraffic: { source: real.source, etaMin: real.etaMin, freeFlowMin: real.freeFlowMin, delayMin: Math.max(0, real.etaMin - real.freeFlowMin) },
  }
}

export async function computeDispatchRoutes(from: LatLng, to: LatLng, signal?: AbortSignal): Promise<DispatchRouteResult> {
  const key = keyFor(from, to)
  const hit = routeCache.get(key)
  // live traffic is only trusted for a couple of minutes
  if (hit && (!hit.realTraffic || Date.now() - hit.computedAt < 2 * 60 * 1000)) return hit
  const pending = routePending.get(key)
  if (pending) return pending
  const task = (async () => {
    // Dijkstra on OpenStreetMap and the live-traffic provider run in parallel.
    const [graphRes, realRes] = await Promise.allSettled([
      (async () => { const g = await loadRoadGraph(from, to, signal); return routeOnGraph(g, from, to) })(),
      fetchRealTrafficRoute(from, to, signal),
    ])
    const real = realRes.status === 'fulfilled' ? realRes.value : null
    let result: DispatchRouteResult
    if (graphRes.status === 'fulfilled') {
      result = real ? mergeRealTraffic(graphRes.value, real) : graphRes.value
    } else if (real) {
      result = realOnly(real, from, to)
    } else {
      throw graphRes.reason instanceof Error ? graphRes.reason : new Error('Route could not be computed')
    }
    if (!real) {
      const why = realRouteLastError()
      if (why) result = { ...result, realTrafficError: why }
    }
    result = { ...result, computedAt: Date.now() }
    routeCache.set(key, result)
    return result
  })()
  routePending.set(key, task)
  try { return await task } finally { routePending.delete(key) }
}

/** Point at `ratio` (0..1) of the way along a polyline, by distance. */
export function pointAlongPath(points: LatLngTuple[], ratio: number): LatLngTuple {
  if (points.length === 0) return [0, 0]
  if (points.length === 1 || ratio <= 0) return points[0]
  if (ratio >= 1) return points[points.length - 1]
  const lens: number[] = []
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const d = haversineM(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1])
    lens.push(d)
    total += d
  }
  let target = total * ratio
  for (let i = 0; i < lens.length; i++) {
    if (target <= lens[i] || i === lens.length - 1) {
      const f = lens[i] === 0 ? 0 : target / lens[i]
      return [
        points[i][0] + (points[i + 1][0] - points[i][0]) * f,
        points[i][1] + (points[i + 1][1] - points[i][1]) * f,
      ]
    }
    target -= lens[i]
  }
  return points[points.length - 1]
}

export const TRAFFIC_SOURCE_LABEL: Record<TrafficSource, string> = {
  'google-routes': 'Real-time Google Maps traffic (route, ETA and congestion colours)',
  'tomtom-routing': 'Real-time TomTom traffic (route, ETA and congestion colours)',
  'google-live': 'Google live traffic (map) · routing uses modelled congestion',
  'tomtom-live': 'TomTom live traffic (map) · routing uses modelled congestion',
  modelled: 'Estimated traffic (time-of-day model)',
}
