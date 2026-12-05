import type { RoadWay } from './roadTiles'
import { classifySegment, type TrafficCategory } from './trafficModel'

export interface RoadSection {
  /** `${wayId}:${index}`; stable, so the fixed-seed traffic noise is stable too */
  id: string
  wayId: number
  highway: string
  name?: string
  ref?: string
  points: Array<[number, number]>
  midLat: number
  midLng: number
  lengthM: number
}

export interface TrafficRoadSegment extends RoadSection {
  category: TrafficCategory
  color: string
  score: number
}

function distanceMeters(a: [number, number], b: [number, number]): number {
  const dy = (b[0] - a[0]) * 111200
  const dx = (b[1] - a[1]) * 111200 * Math.cos(((a[0] + b[0]) / 2) * (Math.PI / 180))
  return Math.hypot(dx, dy)
}

/** Point half-way (by length) along a short polyline. */
function midpoint(points: Array<[number, number]>, total: number): [number, number] {
  let remaining = total / 2
  for (let i = 1; i < points.length; i += 1) {
    const d = distanceMeters(points[i - 1], points[i])
    if (remaining <= d && d > 0) {
      const f = remaining / d
      return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * f, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * f]
    }
    remaining -= d
  }
  return points[points.length - 1]
}

const sectionCache = new WeakMap<RoadWay, RoadSection[]>()

/**
 * Split one OSM way into sections of roughly `maxMeters`, following the way's own
 * vertices (so sections keep every bend). A traffic colour can then change along a
 * long road, e.g. red at a junction and green a kilometre away.
 */
export function sectionsOfWay(way: RoadWay, maxMeters = 240): RoadSection[] {
  const cached = sectionCache.get(way)
  if (cached) return cached
  const out: RoadSection[] = []
  const flush = (points: Array<[number, number]>, length: number) => {
    const [midLat, midLng] = midpoint(points, length)
    out.push({ id: `${way.id}:${out.length}`, wayId: way.id, highway: way.hw, name: way.name, ref: way.ref, points, midLat, midLng, lengthM: length })
  }
  let points: Array<[number, number]> = [way.coords[0]]
  let length = 0
  for (let i = 1; i < way.coords.length; i += 1) {
    points.push(way.coords[i])
    length += distanceMeters(way.coords[i - 1], way.coords[i])
    if (length >= maxMeters && i < way.coords.length - 1) {
      flush(points, length)
      points = [way.coords[i]]
      length = 0
    }
  }
  // a tiny remainder is merged into the previous section instead of becoming its own stub
  if (points.length > 1) {
    const last = out[out.length - 1]
    if (last && length < maxMeters * 0.35) {
      last.points = [...last.points, ...points.slice(1)]
      last.lengthM += length
      const [midLat, midLng] = midpoint(last.points, last.lengthM)
      last.midLat = midLat
      last.midLng = midLng
    } else flush(points, length)
  }
  sectionCache.set(way, out)
  return out
}

/** Sections + congestion category for every way. Deterministic for a given time bucket. */
export function buildTrafficSegments(ways: RoadWay[], when: Date = new Date(), maxMeters = 240): TrafficRoadSegment[] {
  const out: TrafficRoadSegment[] = []
  for (const way of ways) {
    if (way.coords.length < 2) continue
    for (const section of sectionsOfWay(way, maxMeters)) {
      const t = classifySegment({ id: section.id, highway: section.highway, name: section.name, ref: section.ref, lat: section.midLat, lng: section.midLng }, when)
      out.push({ ...section, category: t.category, color: t.color, score: t.score })
    }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Connected runs                                                       */
/* ------------------------------------------------------------------ */

/**
 * A continuous stretch of ONE road that shares one traffic colour. Built from the ~240 m
 * sections so that the map draws a few long, connected coloured lines instead of hundreds
 * of short disconnected dashes.
 */
export interface TrafficRun {
  id: string
  wayId: number
  highway: string
  category: TrafficCategory
  points: Array<[number, number]>
  midLat: number
  midLng: number
  south: number
  west: number
  north: number
  east: number
}

/**
 * Smooth and merge the sections of a way (pass the output of buildTrafficSegments for a SINGLE
 * way, in order):
 *   1. a lone section whose two neighbours agree with each other takes their colour, so one
 *      stray red/yellow dash inside a green road (or the reverse) disappears;
 *   2. consecutive sections with the same colour are joined into one polyline.
 */
export function connectTrafficSegments(segs: TrafficRoadSegment[]): TrafficRun[] {
  if (segs.length === 0) return []
  const cats = segs.map((s) => s.category)
  for (let pass = 0; pass < 2; pass += 1) {
    for (let i = 1; i < cats.length - 1; i += 1) {
      if (cats[i - 1] === cats[i + 1] && cats[i] !== cats[i - 1]) cats[i] = cats[i - 1]
    }
  }
  const runs: TrafficRun[] = []
  let start = 0
  const flush = (from: number, to: number) => {
    const points: Array<[number, number]> = []
    for (let i = from; i <= to; i += 1) {
      const p = segs[i].points
      for (let k = i === from ? 0 : 1; k < p.length; k += 1) points.push(p[k])
    }
    let south = Infinity; let west = Infinity; let north = -Infinity; let east = -Infinity
    for (const [lat, lng] of points) {
      if (lat < south) south = lat
      if (lat > north) north = lat
      if (lng < west) west = lng
      if (lng > east) east = lng
    }
    const mid = points[Math.floor(points.length / 2)]
    runs.push({ id: `${segs[from].id}+${to - from}`, wayId: segs[from].wayId, highway: segs[from].highway, category: cats[from], points, midLat: mid[0], midLng: mid[1], south, west, north, east })
  }
  for (let i = 1; i <= segs.length; i += 1) {
    if (i === segs.length || cats[i] !== cats[start]) { flush(start, i - 1); start = i }
  }
  return runs
}
