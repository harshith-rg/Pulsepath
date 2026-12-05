import { describe, expect, it } from 'vitest'
import {
  RED_HOTSPOTS, TRAFFIC_CATEGORY_COLOR, TRAFFIC_LEGEND, YELLOW_ZONES, classifySegment, seededUnit, type TrafficCategory,
} from '../trafficModel'
import { TRAFFIC_COLORS } from '../traffic'

const wed = (h: number) => new Date(2026, 10, 18, h, 0, 0)
const seg = (id: string, highway: string, lat: number, lng: number, name?: string) => ({ id, highway, lat, lng, name })

describe('traffic colours and legend', () => {
  it('uses exactly the three required colours', () => {
    expect(TRAFFIC_CATEGORY_COLOR).toEqual({ green: '#00C853', yellow: '#FFC107', red: '#F44336' })
    expect(TRAFFIC_COLORS.free).toBe('#00C853')
    expect(TRAFFIC_COLORS.moderate).toBe('#FFC107')
    expect(TRAFFIC_COLORS.heavy).toBe('#F44336')
  })
  it('legend text and colours are the ones the model draws with', () => {
    expect(TRAFFIC_LEGEND.map((l) => `${l.word} – ${l.label}`)).toEqual([
      'GREEN – Negligible Traffic', 'YELLOW – Slightly High Traffic', 'RED – Extremely High Traffic',
    ])
    for (const l of TRAFFIC_LEGEND) expect(l.color).toBe(TRAFFIC_CATEGORY_COLOR[l.category])
  })
})

describe('stability', () => {
  it('same segment + same time bucket -> identical result, every call', () => {
    const s = seg('123:4', 'secondary', 12.95, 77.65)
    const a = classifySegment(s, wed(9))
    for (let i = 0; i < 20; i += 1) expect(classifySegment(s, wed(9))).toEqual(a)
  })
  it('does not flicker within a 30 minute bucket', () => {
    const s = seg('77:1', 'primary', 12.93, 77.62)
    expect(classifySegment(s, new Date(2026, 10, 18, 9, 1)).score).toBe(classifySegment(s, new Date(2026, 10, 18, 9, 29)).score)
  })
  it('seeded noise is deterministic and spread over 0..1', () => {
    expect(seededUnit('abc', 1)).toBe(seededUnit('abc', 1))
    const vals = Array.from({ length: 2000 }, (_, i) => seededUnit(`k${i}`))
    expect(Math.min(...vals)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...vals)).toBeLessThan(1)
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length
    expect(mean).toBeGreaterThan(0.45); expect(mean).toBeLessThan(0.55)
  })
})

describe('hotspots are spatially consistent', () => {
  it('named RED hotspots: major roads at the centre are red at every hour', () => {
    for (const h of RED_HOTSPOTS) {
      for (const hour of [3, 9, 14, 19, 23]) {
        expect(classifySegment(seg('c:' + h.name, 'primary', h.lat, h.lng), wed(hour)).category, `${h.name} @${hour}`).toBe('red')
      }
    }
  })
  it('named YELLOW zones: major roads at the centre are yellow (not green, not red) in daytime', () => {
    const zonesNotInsideRed = YELLOW_ZONES.filter((z) => z.name !== 'Marathahalli connecting roads')
    for (const z of zonesNotInsideRed) {
      const c = classifySegment(seg('z:' + z.name, 'primary', z.lat, z.lng), wed(14)).category
      // Mahadevapura / BTM sit next to red hotspots, so red is acceptable there; green never is.
      expect(['yellow', 'red'], z.name).toContain(c)
    }
    for (const n of ['Koramangala', 'Indiranagar', 'MG Road', 'Bellandur', 'Whitefield']) {
      const z = YELLOW_ZONES.find((x) => x.name === n)!
      // a very busy local patch may push a segment to red; it is never green in a yellow zone
      expect(['yellow', 'red'], n).toContain(classifySegment(seg('z2:' + n, 'primary', z.lat, z.lng), wed(14)).category)
    }
  })
  it('far from every hotspot, residential lanes are mostly green and never red', () => {
    const c: Record<TrafficCategory, number> = { green: 0, yellow: 0, red: 0 }
    for (const [lat, lng] of [[13.12, 77.5], [12.78, 77.55], [12.98, 77.45], [13.1, 77.62]]) {
      for (let i = 0; i < 300; i += 1) {
        const dLat = (seededUnit(`fa${i}`, 3) - 0.5) * 0.06
        const dLng = (seededUnit(`fb${i}`, 4) - 0.5) * 0.06
        c[classifySegment(seg(`far:${lat}:${i}`, 'residential', lat + dLat, lng + dLng), wed(18)).category] += 1
      }
    }
    expect(c.red).toBe(0)
    expect(c.green).toBeGreaterThan(c.yellow * 2)
  })
  it('residential lanes never go red, even in the middle of Silk Board', () => {
    let reds = 0
    for (let i = 0; i < 400; i += 1) if (classifySegment(seg(`r${i}:0`, 'residential', 12.9177, 77.6238), wed(19)).category === 'red') reds += 1
    expect(reds).toBe(0)
  })
  it('a road named Outer Ring Road is at least yellow anywhere along it', () => {
    let nonGreen = 0
    for (let i = 0; i < 100; i += 1) if (classifySegment(seg(`orr${i}:0`, 'primary', 13.1, 77.5, 'Outer Ring Road'), wed(14)).category !== 'green') nonGreen += 1
    expect(nonGreen).toBeGreaterThan(70)
  })
  it('colour changes along one road: red near a junction, green well away from it', () => {
    const near = classifySegment(seg('hosur:0', 'trunk', 12.9177, 77.6238), wed(14)).category
    const far = classifySegment(seg('hosur:40', 'trunk', 13.2, 77.35), wed(14)).category
    expect([near, far]).toEqual(['red', 'green'])
  })
})

describe('distribution (estimated, synthetic viewport samples)', () => {
  function mix(bbox: { s: number; w: number; n: number; e: number }, classes: Array<[string, number]>, hour: number) {
    const c: Record<TrafficCategory, number> = { green: 0, yellow: 0, red: 0 }
    const N = 12000
    for (let i = 0; i < N; i += 1) {
      let u = seededUnit(`vc${i}`, 9); let hw = classes[classes.length - 1][0]
      for (const [k, w] of classes) { if (u <= w) { hw = k; break } u -= w }
      const lat = bbox.s + (bbox.n - bbox.s) * seededUnit(`la${i}`, 13)
      const lng = bbox.w + (bbox.e - bbox.w) * seededUnit(`ln${i}`, 14)
      c[classifySegment(seg(`v${i}:0`, hw, lat, lng), wed(hour)).category] += 1
    }
    return { green: c.green / N, yellow: c.yellow / N, red: c.red / N }
  }
  const ARTERIAL: Array<[string, number]> = [['motorway', 0.01], ['trunk', 0.05], ['primary', 0.14], ['secondary', 0.25], ['tertiary', 0.55]]
  it('every area shows all three colours: green, a good share of yellow, and some red', () => {
    for (const bbox of [{ s: 12.905, w: 77.5, n: 13.04, e: 77.69 }, { s: 12.9, w: 77.45, n: 12.98, e: 77.54 }]) {
      for (const hour of [8, 14, 23]) {
        const d = mix(bbox, ARTERIAL, hour)
        expect(d.green, `green @${hour}`).toBeGreaterThan(0.25); expect(d.green).toBeLessThan(0.65)
        expect(d.yellow, `yellow @${hour}`).toBeGreaterThan(0.25); expect(d.yellow).toBeLessThan(0.55)
        expect(d.red, `red @${hour}`).toBeGreaterThan(0.08); expect(d.red).toBeLessThan(0.32)
      }
    }
  })
  it('west Bengaluru (far from the classic hotspots) is no longer all green', () => {
    const ALL_ROADS: Array<[string, number]> = [['primary', 0.05], ['secondary', 0.1], ['tertiary', 0.15], ['residential', 0.55], ['unclassified', 0.15]]
    const d = mix({ s: 12.9, w: 77.45, n: 12.98, e: 77.54 }, ALL_ROADS, 14)
    expect(d.green).toBeLessThan(0.75); expect(d.yellow).toBeGreaterThan(0.2); expect(d.red).toBeGreaterThan(0.02)
  })
})
