/**
 * Traffic configuration and the fallback traffic model.
 *
 * Real, live traffic needs a provider key (browsers cannot read Google's live
 * traffic without one):
 *   VITE_GOOGLE_MAPS_API_KEY  -> Google Maps (satellite/hybrid) + Google live TrafficLayer
 *   VITE_TOMTOM_API_KEY       -> Esri satellite + TomTom live traffic-flow tiles
 * With no key the app still works: it paints a *modelled* time-of-day traffic
 * layer (clearly labelled "estimated") and the Dijkstra "fastest" route uses the
 * same model so the picture and the routing agree.
 */

// `import.meta.env` only exists under Vite; keep this module importable from scripts/tests.
const viteEnv: Record<string, string | undefined> = (import.meta as { env?: Record<string, string | undefined> }).env ?? {}
export const GOOGLE_MAPS_KEY: string = viteEnv.VITE_GOOGLE_MAPS_API_KEY?.trim() || ''
export const TOMTOM_KEY: string = viteEnv.VITE_TOMTOM_API_KEY?.trim() || ''
export const TOMTOM_STYLE: string = viteEnv.VITE_TOMTOM_TRAFFIC_STYLE?.trim() || 'relative'

export type TrafficSource = 'google-routes' | 'tomtom-routing' | 'google-live' | 'tomtom-live' | 'modelled'

export function tomtomFlowTileUrl(): string {
  return `https://api.tomtom.com/traffic/map/4/tile/flow/${TOMTOM_STYLE}/{z}/{x}/{y}.png?tileSize=256&key=${TOMTOM_KEY}`
}

/**
 * The three traffic colours used everywhere (overlay, legend, route segments):
 *   green  #00C853 - negligible traffic / freely moving
 *   yellow #FFC107 - slightly high traffic / moderate congestion
 *   red    #F44336 - extremely high traffic / severe congestion
 * `free`/`moderate`/`heavy`/`severe` are the routing model's 4 levels; heavy and
 * severe share the red so the legend always matches what is drawn.
 */
export const TRAFFIC_COLORS = {
  free: '#00C853',
  moderate: '#FFC107',
  heavy: '#F44336',
  severe: '#F44336',
} as const

export type TrafficLevelName = keyof typeof TRAFFIC_COLORS

/** level is 0 (free flow) .. 1 (standstill) */
export function levelName(level: number): TrafficLevelName {
  if (level < 0.3) return 'free'
  if (level < 0.6) return 'moderate'
  if (level < 0.85) return 'heavy'
  return 'severe'
}
export const levelColor = (level: number) => TRAFFIC_COLORS[levelName(level)]

/* ---------- Modelled traffic (used for routing weights and the no-key overlay) ---------- */

/** Known Bengaluru congestion hot-spots: lat, lng, radius(km), strength 0..1 */
const HOTSPOTS: Array<[number, number, number, number]> = [
  [12.9177, 77.6238, 1.6, 1.0], // Silk Board
  [13.0007, 77.696, 1.5, 0.95], // KR Puram
  [13.0358, 77.597, 1.5, 0.9], // Hebbal
  [12.9569, 77.7011, 1.6, 0.9], // Marathahalli
  [12.9767, 77.5713, 1.3, 0.85], // Majestic / City Railway Station
  [12.9753, 77.6068, 1.2, 0.8], // MG Road / Brigade Road
  [12.926, 77.6762, 1.4, 0.85], // Bellandur
  [12.9988, 77.6684, 1.2, 0.75], // Tin Factory
  [13.0285, 77.5409, 1.3, 0.75], // Yeshwanthpur
  [12.9255, 77.5468, 1.3, 0.7], // Banashankari
  [12.9352, 77.6245, 1.2, 0.8], // Koramangala
  [12.9784, 77.6408, 1.1, 0.7], // Indiranagar
  [12.8452, 77.6602, 1.4, 0.65], // Electronic City
  [12.9875, 77.7375, 1.5, 0.72], // Whitefield / ITPL
  [12.9935, 77.6812, 1.2, 0.78], // Mahadevapura / Outer Ring Road
  [12.9275, 77.6830, 1.1, 0.82], // Ecospace / Bellandur ORR
  [13.0435, 77.6205, 1.1, 0.68], // Nagawara
  [12.9145, 77.6770, 1.0, 0.68], // Sarjapur Road
  [12.9490, 77.5390, 1.0, 0.62], // Vijayanagar
  [12.9990, 77.5530, 1.0, 0.62], // Rajajinagar
]

const kmPerDegLat = 111.2

/** 0..1 time-of-day multiplier (Bengaluru: heavy 08:00-11:00 and 17:00-21:00). */
export function timeOfDayLoad(date: Date): number {
  const h = date.getHours() + date.getMinutes() / 60
  const weekend = date.getDay() === 0 || date.getDay() === 6
  const bump = (centre: number, width: number) => Math.exp(-((h - centre) ** 2) / (2 * width * width))
  const base = 0.18 + 0.82 * Math.max(0.9 * bump(9.5, 1.3), 1.0 * bump(18.7, 1.7), 0.45 * bump(13.5, 1.4))
  return weekend ? base * 0.7 : base
}

function hash2(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0
  h = (h ^ (h >>> 13)) * 1274126177
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

/** 0..1 spatial intensity: hot-spots plus a stable per-cell variation. */
function spatialIntensity(lat: number, lng: number): number {
  const kmPerDegLng = kmPerDegLat * Math.cos((lat * Math.PI) / 180)
  let hot = 0
  for (const [hl, hg, r, strength] of HOTSPOTS) {
    const dy = (lat - hl) * kmPerDegLat
    const dx = (lng - hg) * kmPerDegLng
    hot = Math.max(hot, strength * Math.exp(-(dx * dx + dy * dy) / (2 * (r * 0.72) ** 2)))
  }
  return Math.min(1, hot)
}

/** How strongly each road class is affected (arterials jam first). */
export function roadSensitivity(highway: string): number {
  switch (highway) {
    case 'motorway': case 'trunk': return 1
    case 'primary': return 0.95
    case 'secondary': return 0.8
    case 'tertiary': return 0.6
    case 'residential': case 'living_street': return 0.4
    default: return 0.55
  }
}

/** Modelled congestion level 0..1 at a point, for a road class, at a moment. */
export function modelledLevel(lat: number, lng: number, highway: string, when: Date = new Date()): number {
  // Deterministic demonstration model: calm lanes stay green, the edges of
  // known Bengaluru congestion zones turn yellow, and only the hottest
  // junction/arterial segments become red. This is estimated, not live data.
  const roadPattern = hash2(Math.floor(lat * 700), Math.floor(lng * 700))
  const peak = 0.45 + 0.55 * timeOfDayLoad(when)
  const hotspot = spatialIntensity(lat, lng)
  const sensitivity = roadSensitivity(highway)
  const quietBase = 0.055 + 0.085 * roadPattern + 0.075 * sensitivity
  const hotspotLoad = hotspot * (0.54 + 0.25 * peak)
  const arterialLoad = peak * Math.max(0, sensitivity - 0.35) * 0.17
  const level = quietBase + hotspotLoad + arterialLoad
  return Math.max(0, Math.min(1, level))
}

/** Travel-time multiplier (>=1) for a congestion level. */
export const timeFactor = (level: number) => 1 + level * 2.6

/** Free-flow urban speeds (km/h) by road class for Bengaluru. */
export function freeFlowKmh(highway: string): number {
  switch (highway) {
    case 'motorway': return 70
    case 'motorway_link': case 'trunk_link': case 'primary_link': return 35
    case 'trunk': return 55
    case 'primary': return 45
    case 'secondary': return 38
    case 'tertiary': return 32
    case 'secondary_link': case 'tertiary_link': return 28
    case 'unclassified': return 28
    case 'residential': return 22
    case 'living_street': return 12
    default: return 25
  }
}

/** Sirens + lane filtering: an ambulance feels only ~60% of the congestion delay. */
export const AMBULANCE_TRAFFIC_SHARE = 0.6
export const AMBULANCE_SPEED_BOOST = 1.2
