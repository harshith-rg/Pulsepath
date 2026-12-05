/**
 * Segment-level ESTIMATED traffic model for the Bengaluru satellite maps.
 *
 * This is demonstration data, NOT a live measurement. Every map in AidFlow
 * (Control Room, Live Tracking, Ambulance Dispatch, AI-call) classifies road
 * segments with this one module, so colours, hotspots and the legend agree.
 *
 * Inputs for one road segment:
 *   - road class        (motorway/trunk/primary jam first, residential rarely)
 *   - hotspot proximity (named red hotspots + yellow zones + corridors)
 *   - time of day       (quantised to 30 minutes so colours do not flicker)
 *   - fixed-seed noise  (derived from the segment id: stable across reloads)
 *
 * Score -> category:  < YELLOW_AT green | < RED_AT yellow | otherwise red.
 */
import { TRAFFIC_COLORS, timeOfDayLoad } from './traffic'

export type TrafficCategory = 'green' | 'yellow' | 'red'

export const TRAFFIC_CATEGORY_COLOR: Record<TrafficCategory, string> = {
  green: TRAFFIC_COLORS.free, // #00C853
  yellow: TRAFFIC_COLORS.moderate, // #FFC107
  red: TRAFFIC_COLORS.heavy, // #F44336
}

/** Legend text: the single source used by every map. */
export const TRAFFIC_LEGEND: ReadonlyArray<{ category: TrafficCategory; word: string; label: string; color: string }> = [
  { category: 'green', word: 'GREEN', label: 'Negligible Traffic', color: TRAFFIC_CATEGORY_COLOR.green },
  { category: 'yellow', word: 'YELLOW', label: 'Slightly High Traffic', color: TRAFFIC_CATEGORY_COLOR.yellow },
  { category: 'red', word: 'RED', label: 'Extremely High Traffic', color: TRAFFIC_CATEGORY_COLOR.red },
]

export const YELLOW_AT = 0.4
export const RED_AT = 0.72
/** Fixed seed: the same segment id always gets the same noise. */
export const TRAFFIC_SEED = 20260115

/* ------------------------------------------------------------------ */
/* Named Bengaluru congestion areas (approximate coordinates, km radii) */
/* ------------------------------------------------------------------ */

interface Hotspot { name: string; lat: number; lng: number; radiusKm: number; strength: number }

/** EXTREMELY HIGH traffic cores. Radius = distance at which the effect fades out. */
export const RED_HOTSPOTS: ReadonlyArray<Hotspot> = [
  { name: 'Silk Board Junction', lat: 12.9177, lng: 77.6238, radiusKm: 4.9, strength: 1 },
  { name: 'KR Puram Junction', lat: 13.001, lng: 77.696, radiusKm: 4.5, strength: 1 },
  { name: 'Marathahalli Bridge', lat: 12.9569, lng: 77.7011, radiusKm: 4.7, strength: 1 },
  { name: 'Hebbal Flyover', lat: 13.0358, lng: 77.597, radiusKm: 4.9, strength: 1 },
  { name: 'Electronic City elevated highway approaches', lat: 12.8452, lng: 77.662, radiusKm: 4.9, strength: 1 },
  // West Bengaluru (approximate): Mysore Road / Nayandahalli and Yeshwanthpur are chronic jam points.
  { name: 'Nayandahalli Junction', lat: 12.9434, lng: 77.5206, radiusKm: 3.2, strength: 1 },
  { name: 'Yeshwanthpur Circle', lat: 13.0285, lng: 77.5409, radiusKm: 3.2, strength: 1 },
]

/** SLIGHTLY HIGH traffic zones. */
export const YELLOW_ZONES: ReadonlyArray<Hotspot> = [
  { name: 'Bellandur', lat: 12.926, lng: 77.6762, radiusKm: 4.6, strength: 0.56 },
  { name: 'Whitefield', lat: 12.977, lng: 77.743, radiusKm: 5.2, strength: 0.55 },
  { name: 'Mahadevapura', lat: 12.9915, lng: 77.686, radiusKm: 3.6, strength: 0.56 },
  { name: 'Marathahalli connecting roads', lat: 12.9569, lng: 77.7011, radiusKm: 6.0, strength: 0.56 },
  { name: 'Koramangala', lat: 12.9352, lng: 77.6245, radiusKm: 4.4, strength: 0.56 },
  { name: 'Indiranagar', lat: 12.9784, lng: 77.6408, radiusKm: 4.2, strength: 0.56 },
  { name: 'MG Road', lat: 12.9753, lng: 77.6068, radiusKm: 4.2, strength: 0.56 },
  { name: 'BTM Layout', lat: 12.9166, lng: 77.6101, radiusKm: 4.4, strength: 0.56 },
  { name: 'Kengeri', lat: 12.9174, lng: 77.4833, radiusKm: 3.0, strength: 0.56 },
  { name: 'Nagarbhavi', lat: 12.9604, lng: 77.512, radiusKm: 2.8, strength: 0.56 },
  { name: 'Rajarajeshwari Nagar', lat: 12.9272, lng: 77.5188, radiusKm: 3.0, strength: 0.56 },
  { name: 'Vijayanagar', lat: 12.9719, lng: 77.53, radiusKm: 3.0, strength: 0.56 },
  { name: 'Jnanabharathi / Bengaluru University', lat: 12.9395, lng: 77.5025, radiusKm: 2.4, strength: 0.56 },
]

interface Corridor { name: string; points: Array<[number, number]>; halfWidthKm: number; strength: number; nameRe?: RegExp }

/** Busy corridors (yellow unless they pass through a red hotspot). */
export const CORRIDORS: ReadonlyArray<Corridor> = [
  {
    name: 'Outer Ring Road',
    halfWidthKm: 0.8,
    strength: 0.58,
    nameRe: /outer\s*ring\s*r(oa)?d|\bORR\b/i,
    points: [
      [12.9177, 77.6238], [12.922, 77.645], [12.926, 77.6762], [12.9345, 77.693], [12.9569, 77.7011],
      [12.9915, 77.693], [13.001, 77.696], [13.013, 77.656], [13.0435, 77.6205], [13.0358, 77.597],
    ],
  },
  {
    name: 'Hosur Road (Silk Board to Electronic City)',
    halfWidthKm: 0.9,
    strength: 0.58,
    nameRe: /hosur\s*r(oa)?d/i,
    points: [
      [12.9177, 77.6238], [12.9075, 77.6255], [12.896, 77.634], [12.888, 77.642], [12.879, 77.651], [12.863, 77.659], [12.8452, 77.664],
    ],
  },
]

/* ------------------------------------------------------------------ */
/* Geometry helpers                                                     */
/* ------------------------------------------------------------------ */

const KM_PER_DEG = 111.2

function distKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const dy = (bLat - aLat) * KM_PER_DEG
  const dx = (bLng - aLng) * KM_PER_DEG * Math.cos(((aLat + bLat) / 2) * (Math.PI / 180))
  return Math.hypot(dx, dy)
}

function distToPolylineKm(lat: number, lng: number, pts: Array<[number, number]>): number {
  const cos = Math.cos(lat * (Math.PI / 180))
  let best = Infinity
  for (let i = 1; i < pts.length; i += 1) {
    const ax = (pts[i - 1][1] - lng) * KM_PER_DEG * cos
    const ay = (pts[i - 1][0] - lat) * KM_PER_DEG
    const bx = (pts[i][1] - lng) * KM_PER_DEG * cos
    const by = (pts[i][0] - lat) * KM_PER_DEG
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy))
  }
  return best
}

/** 1 at the centre, 0 at/after the radius, smooth in between. */
function falloff(distance: number, radius: number): number {
  const x = distance / radius
  if (x >= 1) return 0
  return 1 - x * x * (3 - 2 * x)
}

/** Stable 0..1 value from a string + seed (xmur3-style mix). Same input -> same output. */
export function seededUnit(key: string, salt = 0): number {
  let h = (1779033703 ^ (TRAFFIC_SEED + salt)) | 0
  for (let i = 0; i < key.length; i += 1) {
    h = Math.imul(h ^ key.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507)
  h = Math.imul(h ^ (h >>> 13), 3266489909)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/* ------------------------------------------------------------------ */
/* Local congestion patches                                             */
/* ------------------------------------------------------------------ */

const smooth = (t: number) => t * t * (3 - 2 * t)

function valueNoise(lat: number, lng: number, cellDeg: number, salt: number): number {
  const x = lng / cellDeg
  const y = lat / cellDeg
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = smooth(x - ix)
  const fy = smooth(y - iy)
  const v = (dx: number, dy: number) => seededUnit(`n${salt}:${ix + dx}:${iy + dy}`, 31 + salt)
  const top = v(0, 0) * (1 - fx) + v(1, 0) * fx
  const bottom = v(0, 1) * (1 - fx) + v(1, 1) * fx
  return top * (1 - fy) + bottom * fy
}

/**
 * 0..1 smooth, fixed-seed "busy area" field (patches of roughly 0.5-1.5 km). It makes every part of
 * the city contain some slightly-busy and a few very-busy zones - not only the named hotspots - and
 * because neighbouring roads share a patch, the colours form believable connected areas.
 */
export function congestionField(lat: number, lng: number): number {
  return 0.6 * valueNoise(lat, lng, 0.014, 0) + 0.4 * valueNoise(lat, lng, 0.0055, 1)
}
/** Field value above which a patch starts to add congestion; PATCH_GAIN scales how strongly. */
export const PATCH_START = 0.42
export const PATCH_GAIN = 3.8

/* ------------------------------------------------------------------ */
/* Road class weights                                                   */
/* ------------------------------------------------------------------ */

/** 0..1: how strongly a road class reacts to congestion pressure. */
export function roadClassWeight(highway: string): number {
  switch (highway) {
    case 'motorway': case 'trunk': return 1
    case 'motorway_link': case 'trunk_link': return 0.9
    case 'primary': return 0.92
    case 'primary_link': return 0.82
    case 'secondary': return 0.75
    case 'secondary_link': return 0.65
    case 'tertiary': return 0.55
    case 'tertiary_link': return 0.45
    case 'unclassified': return 0.34
    case 'residential': return 0.24
    case 'living_street': return 0.12
    default: return 0.3
  }
}

/** Quantise time to 30-minute buckets so a segment's colour only changes when conditions do. */
export function timeBucket(when: Date): number {
  return Math.floor(when.getTime() / (30 * 60 * 1000))
}

/* ------------------------------------------------------------------ */
/* The model                                                            */
/* ------------------------------------------------------------------ */

export interface ModelSegment {
  /** Stable id (OSM way id + section index). Drives the fixed-seed noise. */
  id: string
  highway: string
  name?: string
  ref?: string
  /** segment mid point */
  lat: number
  lng: number
}

export interface SegmentTraffic { score: number; category: TrafficCategory; color: string }

export function categoryForScore(score: number): TrafficCategory {
  return score >= RED_AT ? 'red' : score >= YELLOW_AT ? 'yellow' : 'green'
}

/** Congestion score 0..1 for a segment at a time of day. Pure and deterministic. */
export function scoreSegment(seg: ModelSegment, bucket: number): number {
  const cw = roadClassWeight(seg.highway)
  // Residential lanes can be yellow near hotspots but never extreme; arterials can reach red.
  const reaction = 0.35 + 0.65 * cw

  let hot = 0
  for (const h of RED_HOTSPOTS) hot = Math.max(hot, h.strength * falloff(distKm(seg.lat, seg.lng, h.lat, h.lng), h.radiusKm))

  let zone = 0
  for (const z of YELLOW_ZONES) zone = Math.max(zone, z.strength * falloff(distKm(seg.lat, seg.lng, z.lat, z.lng), z.radiusKm))

  let corridor = 0
  const label = `${seg.name ?? ''} ${seg.ref ?? ''}`
  for (const c of CORRIDORS) {
    const byName = c.nameRe !== undefined && c.nameRe.test(label)
    const near = falloff(distToPolylineKm(seg.lat, seg.lng, c.points), c.halfWidthKm)
    corridor = Math.max(corridor, c.strength * Math.max(near, byName ? 1 : 0))
  }

  // Time of day: mild (0.84 at night .. 1.0 at the evening peak) so hotspots stay
  // identifiable at any hour while rush hours are a little worse.
  const tod = timeOfDayLoad(new Date(bucket * 30 * 60 * 1000))
  const pressure = (0.8 + 0.2 * tod) * reaction

  // Fixed-seed variation: every segment keeps its own offset forever.
  const jitter = (seededUnit(seg.id, 1) - 0.5) * (0.1 + 0.1 * cw)
  // A small share of main-road segments is simply busy even far from a hotspot.
  const busyStretch = cw >= 0.55 && seededUnit(seg.id, 2) < 0.07 ? 0.2 : 0

  const base = 0.07 + 0.08 * cw
  const patch = Math.min(1, Math.max(0, congestionField(seg.lat, seg.lng) - PATCH_START) * PATCH_GAIN)
  const load = Math.max(hot, zone, corridor, patch)
  return Math.max(0, Math.min(1, base + pressure * load + (busyStretch + jitter) * (0.6 + 0.4 * cw)))
}

export function classifySegment(seg: ModelSegment, when: Date = new Date()): SegmentTraffic {
  const score = scoreSegment(seg, timeBucket(when))
  const category = categoryForScore(score)
  return { score, category, color: TRAFFIC_CATEGORY_COLOR[category] }
}
