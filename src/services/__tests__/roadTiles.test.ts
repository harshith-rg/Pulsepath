import { describe, expect, it } from 'vitest'
import { RoadTileLoader, parseOverpass, tilesForBox, tiersForZoom, overpassQuery, type RoadWay } from '../roadTiles'
import { buildTrafficSegments, connectTrafficSegments, sectionsOfWay, type TrafficRoadSegment } from '../trafficGeometry'

const BOX = { south: 12.95, west: 77.58, north: 12.99, east: 77.62 }
const okBody = (n = 1) => ({ elements: Array.from({ length: n }, (_, i) => ({ id: 1000 + i, tags: { highway: 'primary', name: 'Test Rd' }, geometry: [{ lat: 12.96, lon: 77.59 }, { lat: 12.961, lon: 77.592 }, { lat: 12.9625, lon: 77.595 }] })) })
const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function settle(loader: RoadTileLoader, want: ReturnType<RoadTileLoader['request']>, max = 4000) {
  const t0 = Date.now()
  while (loader.isBusy(want) && Date.now() - t0 < max) await wait(5)
}
const fast = { store: null, minGapMs: 0, backoffMs: 0 } as const

describe('tiles', () => {
  it('zoom decides which road tiers are requested', () => {
    expect(tiersForZoom(9)).toEqual([])
    expect(tiersForZoom(11)).toEqual(['major', 'mid'])
    expect(tiersForZoom(13)).toEqual(['major', 'mid', 'local'])
    expect(tiersForZoom(16)).toEqual(['major', 'mid', 'local'])
  })
  it('a viewport maps to a bounded number of small tiles (no whole-city query)', () => {
    const z13 = { south: 12.905, west: 77.5, north: 13.04, east: 77.69 }
    const n = tiersForZoom(13).flatMap((t) => tilesForBox(z13, t)).length
    expect(n).toBeLessThan(60)
  })
  it('tile query is small and bounded', () => {
    const t = tilesForBox(BOX, 'mid')[0]
    const q = overpassQuery(t)
    expect(q).toContain('[timeout:20]'); expect(q).toContain('out geom')
    expect(q).toMatch(/secondary\|secondary_link\|tertiary/)
    expect(q).not.toContain('residential')
  })
  it('Overpass 200 + timeout remark is an error, not "no roads"', () => {
    expect(() => parseOverpass({ remark: 'runtime error: Query timed out in "query" at line 1', elements: [] })).toThrow(/timed out/)
    expect(parseOverpass(okBody(2))).toHaveLength(2)
  })
})

describe('loader', () => {
  it('loads tiles, de-duplicates ways that cross tiles, and caches (no second download)', async () => {
    let calls = 0
    const loader = new RoadTileLoader({ ...fast, fetchImpl: async () => { calls += 1; return res(okBody(3)) } })
    const want = loader.request(BOX, 13, { lat: 12.97, lng: 77.6 })
    await settle(loader, want)
    expect(loader.progress(want).loaded).toBe(want.length)
    expect(loader.waysFor(want)).toHaveLength(3) // same 3 way ids returned by every tile -> counted once
    const before = calls
    const again = loader.request(BOX, 13, { lat: 12.97, lng: 77.6 }) // same view = pure cache
    expect(again.length).toBe(want.length)
    await wait(30)
    expect(calls).toBe(before)
  })
  it('keeps pending tiles requested by multiple satellite maps', async () => {
    const loader = new RoadTileLoader({ ...fast, fetchImpl: async () => res(okBody()) })
    const first = loader.request(
      { south: 12.90, west: 77.50, north: 12.94, east: 77.54 },
      11,
      { lat: 12.92, lng: 77.52 },
    )
    const second = loader.request(
      { south: 13.10, west: 77.75, north: 13.14, east: 77.79 },
      11,
      { lat: 13.12, lng: 77.77 },
    )
    await settle(loader, first)
    await settle(loader, second)
    expect(loader.progress(first).loaded).toBe(first.length)
    expect(loader.progress(second).loaded).toBe(second.length)
  })
  it('never exceeds the concurrency limit', async () => {
    let active = 0; let peak = 0
    const loader = new RoadTileLoader({ ...fast, concurrency: 2, fetchImpl: async () => { active += 1; peak = Math.max(peak, active); await wait(15); active -= 1; return res(okBody()) } })
    const want = loader.request({ south: 12.9, west: 77.5, north: 13.04, east: 77.69 }, 14, { lat: 12.97, lng: 77.6 })
    await settle(loader, want)
    expect(peak).toBeLessThanOrEqual(2)
    expect(loader.progress(want).loaded).toBe(want.length)
  })
  it('throttles request starts', async () => {
    const starts: number[] = []
    const loader = new RoadTileLoader({ store: null, backoffMs: 0, minGapMs: 40, fetchImpl: async () => { starts.push(Date.now()); return res(okBody()) } })
    const want = loader.request(BOX, 13, { lat: 12.97, lng: 77.6 })
    await settle(loader, want)
    for (let i = 1; i < starts.length; i += 1) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(35)
  })
  it('retries on another mirror after 429 / 504 / timeout-remark and then succeeds', async () => {
    const seen: string[] = []
    const loader = new RoadTileLoader({
      ...fast, endpoints: ['https://a.test/i', 'https://b.test/i', 'https://c.test/i'], concurrency: 1,
      fetchImpl: async (url) => {
        seen.push(String(url))
        if (String(url).startsWith('https://a.test')) return res({}, 429)
        if (String(url).startsWith('https://b.test')) return res({ remark: 'runtime error: Query timed out', elements: [] })
        return res(okBody())
      },
    })
    const want = loader.request({ south: 12.96, west: 77.59, north: 12.961, east: 77.591 }, 11, { lat: 12.96, lng: 77.59 })
    await settle(loader, want)
    expect(loader.progress(want).loaded).toBe(want.length)
    expect(seen.some((u) => u.startsWith('https://c.test'))).toBe(true)
  })
  it('reports failure honestly (not loaded, error text) when every mirror is down, and does not hammer', async () => {
    let calls = 0
    const loader = new RoadTileLoader({ ...fast, fetchImpl: async () => { calls += 1; throw new TypeError('Failed to fetch') } })
    const want = loader.request(BOX, 11, { lat: 12.97, lng: 77.6 })
    await settle(loader, want)
    const p = loader.progress(want)
    expect(p.loaded).toBe(0); expect(p.failed).toBe(want.length)
    expect(p.lastError).toMatch(/unreachable|blocked|offline/i)
    const after = calls
    loader.request(BOX, 11, { lat: 12.97, lng: 77.6 }) // panning again right away must not re-request failed tiles
    await wait(30)
    expect(calls).toBe(after)
    loader.retry() // "Retry now" button
    const w2 = loader.request(BOX, 11, { lat: 12.97, lng: 77.6 })
    await settle(loader, w2)
    expect(calls).toBeGreaterThan(after)
  })
  it('a failure is remembered after its cool-down expires (status can never get stuck on "loading")', async () => {
    let clock = 1_000_000
    const loader = new RoadTileLoader({ ...fast, now: () => clock, fetchImpl: async () => { throw new TypeError('Failed to fetch') } })
    const want = loader.request(BOX, 11, { lat: 12.97, lng: 77.6 })
    await settle(loader, want)
    clock += 10 * 60_000 // far beyond every cool-down
    const p = loader.progress(want)
    expect(p.failed).toBe(want.length)
    expect(loader.isBusy(want)).toBe(false)
  })
  it('fails fast when every mirror is cooling down (does not send a doomed request per tile)', async () => {
    let calls = 0
    const loader = new RoadTileLoader({ ...fast, endpoints: ['https://a.test/i', 'https://b.test/i'], concurrency: 1, fetchImpl: async () => { calls += 1; return res({}, 503) } })
    const want = loader.request({ south: 12.9, west: 77.5, north: 13.04, east: 77.69 }, 14, { lat: 12.97, lng: 77.6 })
    expect(want.length).toBeGreaterThan(8)
    await settle(loader, want)
    expect(calls).toBeLessThanOrEqual(4)
    expect(loader.progress(want).failed).toBe(want.length)
  })
  it('uses POST (no giant URL, no CORS pre-flight)', async () => {
    let method = ''; let ctype = ''
    const loader = new RoadTileLoader({ ...fast, fetchImpl: async (_u, init) => { method = String(init?.method); ctype = String((init?.headers as Record<string, string>)['Content-Type']); return res(okBody()) } })
    await settle(loader, loader.request(BOX, 11, { lat: 12.97, lng: 77.6 }))
    expect(method).toBe('POST'); expect(ctype).toBe('application/x-www-form-urlencoded')
  })
})

describe('sections follow the real road geometry', () => {
  // a road with a bend: east 600 m, then north 600 m
  const lat0 = 12.96; const lng0 = 77.6
  const mPerLng = 111200 * Math.cos(lat0 * Math.PI / 180)
  const coords: Array<[number, number]> = []
  for (let i = 0; i <= 12; i += 1) coords.push([lat0, lng0 + (i * 50) / mPerLng])
  for (let i = 1; i <= 12; i += 1) coords.push([lat0 + (i * 50) / 111200, lng0 + 600 / mPerLng])
  const way: RoadWay = { id: 42, hw: 'secondary', coords }
  it('splits into ~240 m sections that only use the way\'s own vertices (no straight shortcuts)', () => {
    const secs = sectionsOfWay(way)
    expect(secs.length).toBeGreaterThanOrEqual(4)
    const all = new Set(coords.map((c) => c.join(',')))
    for (const s of secs) for (const p of s.points) expect(all.has(p.join(','))).toBe(true)
    // consecutive sections share their end/start vertex -> continuous line
    for (let i = 1; i < secs.length; i += 1) expect(secs[i].points[0]).toEqual(secs[i - 1].points[secs[i - 1].points.length - 1])
    expect(secs.reduce((a, s) => a + s.lengthM, 0)).toBeGreaterThan(1150)
  })
  it('colour of a section is stable between loads and ids are stable', () => {
    const a = buildTrafficSegments([way], new Date(2026, 10, 18, 9))
    const b = buildTrafficSegments([{ ...way, coords: [...coords] }], new Date(2026, 10, 18, 9))
    expect(b.map((s) => [s.id, s.category])).toEqual(a.map((s) => [s.id, s.category]))
  })
})

describe('connected traffic runs', () => {
  const sec = (i: number, category: 'green' | 'yellow' | 'red'): TrafficRoadSegment => ({
    id: `9:${i}`, wayId: 9, highway: 'primary', points: [[12.9 + i * 0.002, 77.6], [12.9 + (i + 1) * 0.002, 77.6]],
    midLat: 12.9 + i * 0.002 + 0.001, midLng: 77.6, lengthM: 220, category, color: '#000', score: 0,
  })
  it('merges neighbouring sections of the same colour into one continuous polyline', () => {
    const runs = connectTrafficSegments([sec(0, 'red'), sec(1, 'red'), sec(2, 'red'), sec(3, 'green'), sec(4, 'green')])
    expect(runs.map((r) => r.category)).toEqual(['red', 'green'])
    expect(runs[0].points).toHaveLength(4)
    // the red run ends exactly where the green run starts: no gap
    expect(runs[0].points[runs[0].points.length - 1]).toEqual(runs[1].points[0])
  })
  it('removes a lone stray section so a road does not look like a string of dashes', () => {
    const runs = connectTrafficSegments([sec(0, 'yellow'), sec(1, 'yellow'), sec(2, 'green'), sec(3, 'yellow'), sec(4, 'yellow')])
    expect(runs.map((r) => r.category)).toEqual(['yellow'])
  })
  it('keeps real colour changes along a road', () => {
    const runs = connectTrafficSegments([sec(0, 'green'), sec(1, 'green'), sec(2, 'yellow'), sec(3, 'yellow'), sec(4, 'red'), sec(5, 'red')])
    expect(runs.map((r) => r.category)).toEqual(['green', 'yellow', 'red'])
  })
})
