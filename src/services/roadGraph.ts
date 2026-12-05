import type { CsrGraph } from './dijkstra'

/**
 * Builds a drivable road graph from OpenStreetMap (Overpass API) for the area
 * around an ambulance and an emergency, then converts it into a compact CSR
 * graph for Dijkstra. Graphs are cached per area so nearby dispatches reuse them.
 */

export interface RoadGraph extends CsrGraph {
  /** per-edge attributes, indexed like adjTo */
  edgeLenM: Float32Array
  edgeClass: Uint8Array
  edgeMidLat: Float64Array
  edgeMidLng: Float64Array
  /** nodes belonging to the largest connected component (valid snap targets) */
  inMain: Uint8Array
  bbox: BBox
  source: string
}

export interface BBox { south: number; west: number; north: number; east: number }

export const HIGHWAY_CLASSES = [
  'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
  'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified',
  'residential', 'living_street',
] as const
export const classIndex = (hw: string) => Math.max(0, HIGHWAY_CLASSES.indexOf(hw as never))

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
]

export function haversineM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180
  const dLat = (bLat - aLat) * rad
  const dLng = (bLng - aLng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2
  return 6371000 * 2 * Math.asin(Math.sqrt(h))
}

interface OverpassElement {
  type: 'node' | 'way'
  id: number
  lat?: number
  lon?: number
  nodes?: number[]
  tags?: Record<string, string>
}

/** Pure function: Overpass JSON -> graph. Exported for tests. */
export function buildRoadGraph(elements: OverpassElement[], bbox: BBox, source = 'OpenStreetMap'): RoadGraph {
  const idToIdx = new Map<number, number>()
  const lats: number[] = []
  const lngs: number[] = []
  for (const el of elements) {
    if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
      idToIdx.set(el.id, lats.length)
      lats.push(el.lat)
      lngs.push(el.lon)
    }
  }

  const from: number[] = []
  const to: number[] = []
  const cls: number[] = []
  for (const el of elements) {
    if (el.type !== 'way' || !el.nodes || !el.tags?.highway) continue
    const hw = el.tags.highway
    if (!(HIGHWAY_CLASSES as readonly string[]).includes(hw)) continue
    const oneway = el.tags.oneway
    const forwardOnly = oneway === 'yes' || oneway === 'true' || oneway === '1' || el.tags.junction === 'roundabout' || hw === 'motorway'
    const reverseOnly = oneway === '-1' || oneway === 'reverse'
    const c = classIndex(hw)
    for (let i = 0; i + 1 < el.nodes.length; i++) {
      const a = idToIdx.get(el.nodes[i])
      const b = idToIdx.get(el.nodes[i + 1])
      if (a === undefined || b === undefined || a === b) continue
      if (!reverseOnly) { from.push(a); to.push(b); cls.push(c) }
      if (!forwardOnly) { from.push(b); to.push(a); cls.push(c) }
    }
  }

  const n = lats.length
  const m = from.length
  const adjStart = new Uint32Array(n + 1)
  for (let e = 0; e < m; e++) adjStart[from[e] + 1]++
  for (let i = 0; i < n; i++) adjStart[i + 1] += adjStart[i]
  const fill = adjStart.slice(0, n)
  const adjTo = new Uint32Array(m)
  const edgeLenM = new Float32Array(m)
  const edgeClass = new Uint8Array(m)
  const edgeMidLat = new Float64Array(m)
  const edgeMidLng = new Float64Array(m)
  for (let e = 0; e < m; e++) {
    const slot = fill[from[e]]++
    adjTo[slot] = to[e]
    edgeLenM[slot] = haversineM(lats[from[e]], lngs[from[e]], lats[to[e]], lngs[to[e]])
    edgeClass[slot] = cls[e]
    edgeMidLat[slot] = (lats[from[e]] + lats[to[e]]) / 2
    edgeMidLng[slot] = (lngs[from[e]] + lngs[to[e]]) / 2
  }

  // largest weakly-connected component, so points never snap onto an isolated fragment
  const parent = new Int32Array(n)
  for (let i = 0; i < n; i++) parent[i] = i
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] }
    return x
  }
  for (let e = 0; e < m; e++) {
    const a = find(from[e])
    const b = find(to[e])
    if (a !== b) parent[a] = b
  }
  const size = new Map<number, number>()
  for (let i = 0; i < n; i++) { const r = find(i); size.set(r, (size.get(r) || 0) + 1) }
  let bestRoot = -1
  let bestSize = 0
  size.forEach((s, r) => { if (s > bestSize) { bestSize = s; bestRoot = r } })
  const inMain = new Uint8Array(n)
  for (let i = 0; i < n; i++) if (find(i) === bestRoot) inMain[i] = 1

  return {
    n, nodeLat: Float64Array.from(lats), nodeLng: Float64Array.from(lngs),
    adjStart, adjTo, edgeLenM, edgeClass, edgeMidLat, edgeMidLng, inMain, bbox, source,
  }
}

/** Nearest few graph nodes (in the main component) to a point. */
export function nearestNodes(g: RoadGraph, lat: number, lng: number, k = 4): Array<{ node: number; distM: number }> {
  const best: Array<{ node: number; distM: number }> = []
  const cosLat = Math.cos((lat * Math.PI) / 180)
  for (let i = 0; i < g.n; i++) {
    if (!g.inMain[i]) continue
    const dy = (g.nodeLat[i] - lat) * 111200
    const dx = (g.nodeLng[i] - lng) * 111200 * cosLat
    const d2 = dx * dx + dy * dy
    if (best.length < k || d2 < best[best.length - 1].distM) {
      best.push({ node: i, distM: d2 })
      best.sort((a, b) => a.distM - b.distM)
      if (best.length > k) best.pop()
    }
  }
  return best.map((b) => ({ node: b.node, distM: haversineM(lat, lng, g.nodeLat[b.node], g.nodeLng[b.node]) }))
}

/* ------------------------------ fetching + cache ------------------------------ */

const graphCache: RoadGraph[] = []
const inflight = new Map<string, Promise<RoadGraph>>()

const contains = (b: BBox, lat: number, lng: number, margin: number) =>
  lat >= b.south + margin && lat <= b.north - margin && lng >= b.west + margin && lng <= b.east - margin

function overpassQuery(b: BBox, includeResidential: boolean): string {
  const classes = HIGHWAY_CLASSES.filter((c) => includeResidential || (c !== 'residential' && c !== 'living_street')).join('|')
  return `[out:json][timeout:40];way["highway"~"^(${classes})$"]["access"!~"^(private|no)$"](${b.south},${b.west},${b.north},${b.east});out body;>;out skel qt;`
}

async function fetchOverpass(query: string, signal?: AbortSignal): Promise<OverpassElement[]> {
  let lastError: unknown = null
  for (const url of OVERPASS_ENDPOINTS) {
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 9000)
    const onAbort = () => ctrl.abort()
    signal?.addEventListener('abort', onAbort)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: 'data=' + encodeURIComponent(query),
        signal: ctrl.signal,
      })
      if (!res.ok) throw new Error(`Overpass ${res.status}`)
      const json = (await res.json()) as { elements?: OverpassElement[] }
      if (!json.elements || json.elements.length === 0) throw new Error('Overpass returned no road data')
      return json.elements
    } catch (e) {
      lastError = e
    } finally {
      window.clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  throw new Error(`Road network unavailable (${lastError instanceof Error ? lastError.message : 'network error'})`)
}

/**
 * Road graph covering both points. Reuses a cached graph when one already covers
 * them; otherwise downloads the surrounding area (padded so nearby dispatches
 * reuse it).
 */
export async function loadRoadGraph(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
  signal?: AbortSignal,
): Promise<RoadGraph> {
  for (const g of graphCache) {
    if (contains(g.bbox, a.lat, a.lng, 0.003) && contains(g.bbox, b.lat, b.lng, 0.003)) return g
  }
  const pad = 0.015
  const bbox: BBox = {
    south: Math.min(a.lat, b.lat) - pad,
    north: Math.max(a.lat, b.lat) + pad,
    west: Math.min(a.lng, b.lng) - pad,
    east: Math.max(a.lng, b.lng) + pad,
  }
  const span = Math.max(bbox.north - bbox.south, bbox.east - bbox.west)
  if (span > 0.3) throw new Error('Ambulance and emergency are too far apart for the local road graph')
  const includeResidential = span <= 0.045
  const key = [bbox.south, bbox.west, bbox.north, bbox.east].map((v) => v.toFixed(3)).join(',')
  const existing = inflight.get(key)
  if (existing) return existing
  const task = (async () => {
    const elements = await fetchOverpass(overpassQuery(bbox, includeResidential), signal)
    const g = buildRoadGraph(elements, bbox)
    graphCache.unshift(g)
    if (graphCache.length > 6) graphCache.pop()
    return g
  })()
  inflight.set(key, task)
  try { return await task } finally { inflight.delete(key) }
}

/**
 * Road graph covering several points at once (e.g. the emergency plus the nearest
 * few ambulances) so one Dijkstra graph can rank all of them.
 */
export async function loadRoadGraphForPoints(
  points: Array<{ lat: number; lng: number }>,
  signal?: AbortSignal,
): Promise<RoadGraph> {
  if (points.length === 0) throw new Error('No points to build a road graph for')
  for (const g of graphCache) {
    if (points.every((p) => contains(g.bbox, p.lat, p.lng, 0.003))) return g
  }
  const pad = 0.015
  const bbox: BBox = {
    south: Math.min(...points.map((p) => p.lat)) - pad,
    north: Math.max(...points.map((p) => p.lat)) + pad,
    west: Math.min(...points.map((p) => p.lng)) - pad,
    east: Math.max(...points.map((p) => p.lng)) + pad,
  }
  const span = Math.max(bbox.north - bbox.south, bbox.east - bbox.west)
  if (span > 0.3) throw new Error('Ambulances and emergency are too far apart for the local road graph')
  const includeResidential = span <= 0.045
  const key = [bbox.south, bbox.west, bbox.north, bbox.east].map((v) => v.toFixed(3)).join(',')
  const existing = inflight.get(key)
  if (existing) return existing
  const task = (async () => {
    const elements = await fetchOverpass(overpassQuery(bbox, includeResidential), signal)
    const g = buildRoadGraph(elements, bbox)
    graphCache.unshift(g)
    if (graphCache.length > 6) graphCache.pop()
    return g
  })()
  inflight.set(key, task)
  try { return await task } finally { inflight.delete(key) }
}
