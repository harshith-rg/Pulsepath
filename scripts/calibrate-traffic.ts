/**
 * Prints the colour split produced by the estimated traffic model on SYNTHETIC
 * sample points (a stand-in for real OSM segments). Run: npx tsx scripts/calibrate-traffic.ts
 */
import { RED_HOTSPOTS, YELLOW_ZONES, classifySegment, seededUnit, type TrafficCategory } from '../src/services/trafficModel'

const mix: Array<[string, number]> = [['motorway', 0.01], ['trunk', 0.02], ['primary', 0.06], ['secondary', 0.09], ['tertiary', 0.12], ['unclassified', 0.15], ['residential', 0.55]]
function pickClass(u: number) { let a = 0; for (const [c, w] of mix) { a += w; if (u <= a) return c } return 'residential' }
function gauss(i: number, salt: number) { const u = Math.max(1e-9, seededUnit(`g${i}`, salt)); const v = seededUnit(`g${i}`, salt + 1); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) }

function run(label: string, hours: number, filter: (c: string) => boolean = () => true) {
  const when = new Date(2026, 10, 18, hours, 0, 0) // a Wednesday
  const counts: Record<TrafficCategory, number> = { green: 0, yellow: 0, red: 0 }
  let n = 0
  for (let i = 0; i < 60000; i += 1) {
    const hw = pickClass(seededUnit(`c${i}`, 7))
    if (!filter(hw)) continue
    // urban-weighted: 70% gaussian around the centre, 30% uniform over the metro area
    const urban = seededUnit(`u${i}`, 3) < 0.7
    const lat = urban ? 12.9716 + 0.075 * gauss(i, 11) : 12.8 + 0.3 * seededUnit(`la${i}`, 5)
    const lng = urban ? 77.62 + 0.08 * gauss(i, 21) : 77.45 + 0.4 * seededUnit(`ln${i}`, 6)
    counts[classifySegment({ id: `${i}:0`, highway: hw, lat, lng }, when).category] += 1
    n += 1
  }
  const pct = (k: TrafficCategory) => `${((100 * counts[k]) / n).toFixed(1)}%`
  console.log(`${label.padEnd(44)} green ${pct('green')}  yellow ${pct('yellow')}  red ${pct('red')}   (n=${n})`)
}
run('All road classes, 08:30', 8.5)
run('All road classes, 14:00', 14)
run('All road classes, 23:00', 23)
run('Arterials only (zoom 13 view), 08:30', 8.5, (c) => ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(c))
run('Arterials only (zoom 13 view), 23:00', 23, (c) => ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(c))


/** Uniform samples inside a map viewport using a typical OSM arterial mix (tertiary-heavy). */
function view(label: string, b: { s: number; w: number; n: number; e: number }, hours: number, classes: Array<[string, number]>) {
  const when = new Date(2026, 10, 18, hours, 0, 0)
  const counts: Record<TrafficCategory, number> = { green: 0, yellow: 0, red: 0 }
  const N = 30000
  for (let i = 0; i < N; i += 1) {
    let u = seededUnit(`vc${i}`, 9); let hw = classes[classes.length - 1][0]
    for (const [c, w] of classes) { if (u <= w) { hw = c; break } u -= w }
    const lat = b.s + (b.n - b.s) * seededUnit(`vla${i}`, 13)
    const lng = b.w + (b.e - b.w) * seededUnit(`vln${i}`, 14)
    counts[classifySegment({ id: `v${i}:0`, highway: hw, lat, lng }, when).category] += 1
  }
  const pct = (k: TrafficCategory) => `${((100 * counts[k]) / N).toFixed(1)}%`
  console.log(`${label.padEnd(52)} green ${pct('green')}  yellow ${pct('yellow')}  red ${pct('red')}`)
}
const ARTERIAL: Array<[string, number]> = [['motorway', 0.01], ['trunk', 0.05], ['primary', 0.14], ['secondary', 0.25], ['tertiary', 0.55]]
const ALL: Array<[string, number]> = [['trunk', 0.02], ['primary', 0.05], ['secondary', 0.09], ['tertiary', 0.17], ['unclassified', 0.12], ['residential', 0.55]]
const CONTROL_ROOM_VIEW = { s: 12.905, w: 77.5, n: 13.04, e: 77.69 } // zoom 13 centred on the city
const EAST_VIEW = { s: 12.9, w: 77.62, n: 13.05, e: 77.78 } // Marathahalli / KR Puram / Whitefield side
console.log('\nViewport samples')
view('Control Room default view, arterial+tertiary, 08:30', CONTROL_ROOM_VIEW, 8.5, ARTERIAL)
view('Control Room default view, arterial+tertiary, 23:00', CONTROL_ROOM_VIEW, 23, ARTERIAL)
view('Control Room default view, ALL classes, 14:00', CONTROL_ROOM_VIEW, 14, ALL)
view('East Bengaluru view, arterial+tertiary, 14:00', EAST_VIEW, 14, ARTERIAL)

console.log('\nPer-hotspot ring check (primary road, 14:00): category at distance from the centre')
for (const h of [...RED_HOTSPOTS, ...YELLOW_ZONES]) {
  const row: string[] = []
  for (const km of [0, 0.5, 1, 1.5, 2, 3, 4.5]) {
    const lat = h.lat + km / 111.2
    const c = classifySegment({ id: 'ring:' + h.name, highway: 'primary', lat, lng: h.lng }, new Date(2026, 10, 18, 14, 0)).category
    row.push(`${km}km:${c[0].toUpperCase()}`)
  }
  console.log(h.name.padEnd(46), row.join('  '))
}
