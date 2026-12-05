import L from 'leaflet'
import { MIN_TRAFFIC_ZOOM, getSharedRoadLoader, type RoadTileLoader, type TileRef } from '../../services/roadTiles'
import { buildTrafficSegments, connectTrafficSegments, type TrafficRun } from '../../services/trafficGeometry'
import { TRAFFIC_CATEGORY_COLOR, timeBucket, type TrafficCategory } from '../../services/trafficModel'

/**
 * The ONE traffic-on-roads renderer. Control Room, Live Tracking, Ambulance Dispatch
 * and the AI-call map all attach this to their Leaflet map.
 *
 * Only main roads are drawn (major + secondary/tertiary; never residential lanes), as
 * continuous polylines that follow the OpenStreetMap road geometry:
 *   - RED / YELLOW : busy stretches, drawn bold with a dark casing so they pop on satellite imagery
 *   - GREEN        : only a thin, translucent hint on the biggest arterials, so the map is NOT
 *                    painted green everywhere and the red/yellow stretches stay the focus
 * Sections of one road are smoothed and merged into runs (see connectTrafficSegments) so the
 * lines look connected instead of broken into dashes.
 * The overlay sits in its own pane (z-index 450): above the satellite and place-label
 * tiles, below routes (460) and below every marker/popup (600+), so hospital,
 * ambulance and incident markers are never covered.
 */

export type TrafficOverlayState = 'off' | 'zoom' | 'loading' | 'ready' | 'partial' | 'error'

export interface TrafficOverlayStatus {
  state: TrafficOverlayState
  message: string
  /** road sections currently drawn in the visible map area, per colour */
  counts: Record<TrafficCategory, number> & { total: number }
  tiles: { loaded: number; total: number; failed: number }
}

export const EMPTY_TRAFFIC_STATUS: TrafficOverlayStatus = {
  state: 'off', message: 'Traffic layer off', counts: { green: 0, yellow: 0, red: 0, total: 0 }, tiles: { loaded: 0, total: 0, failed: 0 },
}

export const TRAFFIC_PANE = 'af-traffic'
export const TRAFFIC_PANE_Z = 450
const CASING_COLOR = '#07111f'

const MAJOR = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link'])
const MID = new Set(['secondary', 'secondary_link', 'tertiary', 'tertiary_link'])
export type RoadSize = 'major' | 'mid' | 'local'
export const roadSize = (highway: string): RoadSize => (MAJOR.has(highway) ? 'major' : MID.has(highway) ? 'mid' : 'local')
const SIZE_FACTOR: Record<RoadSize, number> = { major: 1, mid: 0.78, local: 0.55 }

/** Line widths (px): bold for busy (yellow/red) stretches, thinner on smaller roads; green is always a thin hint. */
export function trafficWeights(zoom: number, size: RoadSize = 'major'): { casing: number; line: number; green: number } {
  const base = zoom <= 11 ? 3.6 : zoom <= 13 ? 4.6 : zoom <= 15 ? 5.8 : zoom <= 17 ? 7.5 : 9
  const f = SIZE_FACTOR[size]
  const line = base * f
  return { casing: line + 2.5, line, green: Math.max(1.6, base * 0.4 * f) }
}

export function ensureTrafficPane(map: L.Map): string {
  if (!map.getPane(TRAFFIC_PANE)) {
    const pane = map.createPane(TRAFFIC_PANE)
    pane.style.zIndex = String(TRAFFIC_PANE_Z)
    pane.style.pointerEvents = 'none'
  }
  return TRAFFIC_PANE
}

const toBox = (b: L.LatLngBounds) => ({ south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() })

export class TrafficOverlay {
  private readonly map: L.Map
  private readonly loader: RoadTileLoader
  private readonly onStatus: (s: TrafficOverlayStatus) => void
  private readonly renderer: L.Canvas
  private group: L.LayerGroup | null = null
  private enabled = true
  private destroyed = false
  private want: TileRef[] = []
  private moveTimer: ReturnType<typeof setTimeout> | undefined
  private drawTimer: ReturnType<typeof setTimeout> | undefined
  private autoRetryTimer: ReturnType<typeof setTimeout> | undefined
  private clock: ReturnType<typeof setInterval> | undefined
  private autoRetries = 0
  private lastSig = ''
  private lastStatusJson = ''
  private unsubscribe: () => void
  private readonly classified = new Map<number, { bucket: number; runs: TrafficRun[] }>()

  constructor(map: L.Map, onStatus: (s: TrafficOverlayStatus) => void, opts: { enabled?: boolean; loader?: RoadTileLoader } = {}) {
    this.map = map
    this.onStatus = onStatus
    this.loader = opts.loader ?? getSharedRoadLoader()
    this.enabled = opts.enabled ?? true
    this.renderer = L.canvas({ padding: 0.35, pane: ensureTrafficPane(map) })
    this.unsubscribe = this.loader.onChange(() => this.scheduleDraw())
    map.on('moveend zoomend resize', this.scheduleRefresh)
    // Re-colour when the 30-minute time-of-day bucket changes (not on every tick).
    this.clock = setInterval(() => { if (this.enabled) this.scheduleDraw() }, 60_000)
    this.refresh()
  }

  setEnabled(on: boolean) {
    if (on === this.enabled) return
    this.enabled = on
    this.autoRetries = 0
    this.refresh()
  }

  /** "Retry" button: clears failure cool-downs and loads again. */
  retry() {
    this.loader.retry()
    this.autoRetries = 0
    this.refresh()
  }

  destroy() {
    this.destroyed = true
    clearTimeout(this.moveTimer)
    clearTimeout(this.drawTimer)
    clearTimeout(this.autoRetryTimer)
    if (this.clock) clearInterval(this.clock)
    this.unsubscribe()
    this.map.off('moveend zoomend resize', this.scheduleRefresh)
    this.clearLayers()
  }

  /* ----------------------------- internals ----------------------------- */

  private scheduleRefresh = () => {
    if (this.destroyed) return
    clearTimeout(this.moveTimer)
    this.moveTimer = setTimeout(() => { this.autoRetries = 0; this.refresh() }, 220)
  }

  private scheduleDraw() {
    if (this.destroyed || this.drawTimer) return
    this.drawTimer = setTimeout(() => { this.drawTimer = undefined; this.redraw() }, 120)
  }

  private clearLayers() {
    if (this.group) { this.group.remove(); this.group = null }
    this.lastSig = ''
  }

  private emit(status: TrafficOverlayStatus) {
    const json = JSON.stringify(status)
    if (json === this.lastStatusJson) return
    this.lastStatusJson = json
    this.onStatus(status)
  }

  private refresh() {
    if (this.destroyed) return
    if (!this.enabled) { this.want = []; this.clearLayers(); this.emit(EMPTY_TRAFFIC_STATUS); return }
    const zoom = this.map.getZoom()
    const size = this.map.getSize()
    if (zoom < MIN_TRAFFIC_ZOOM) {
      this.want = []
      this.clearLayers()
      this.emit({ ...EMPTY_TRAFFIC_STATUS, state: 'zoom', message: 'Zoom in to see traffic on the roads' })
      return
    }
    if (size.x === 0 || size.y === 0) return // hidden panel: a resize event will call us again
    // Load a margin around the view so a small pan does not show an empty edge.
    const view = this.map.getBounds().pad(0.2)
    const c = this.map.getCenter()
    this.want = this.loader.request(toBox(view), zoom, { lat: c.lat, lng: c.lng })
    this.redraw()
  }

  private runsFor(bucket: number): TrafficRun[] {
    const when = new Date(bucket * 30 * 60 * 1000)
    const out: TrafficRun[] = []
    for (const way of this.loader.waysFor(this.want)) {
      let hit = this.classified.get(way.id)
      if (!hit || hit.bucket !== bucket) {
        hit = { bucket, runs: connectTrafficSegments(buildTrafficSegments([way], when)) }
        this.classified.set(way.id, hit)
      }
      for (const r of hit.runs) out.push(r)
    }
    return out
  }

  private redraw() {
    if (this.destroyed || !this.enabled) return
    const zoom = this.map.getZoom()
    if (zoom < MIN_TRAFFIC_ZOOM) return
    const bucket = timeBucket(new Date())
    const drawBounds = this.map.getBounds().pad(0.3)
    const viewBounds = this.map.getBounds()
    const inDraw: TrafficRun[] = []
    const counts = { green: 0, yellow: 0, red: 0, total: 0 }
    for (const r of this.runsFor(bucket)) {
      if (!drawBounds.intersects(L.latLngBounds([r.south, r.west], [r.north, r.east]))) continue
      inDraw.push(r)
      if (viewBounds.contains([r.midLat, r.midLng])) { counts[r.category] += 1; counts.total += 1 }
    }

    const sig = `${bucket}|${zoom}|${inDraw.length}|${inDraw[0]?.id ?? ''}|${inDraw[inDraw.length - 1]?.id ?? ''}`
    if (sig !== this.lastSig) {
      this.lastSig = sig
      const next = L.layerGroup()
      if (inDraw.length > 0) {
        const style = { pane: TRAFFIC_PANE, renderer: this.renderer, interactive: false, lineCap: 'round' as const, lineJoin: 'round' as const, smoothFactor: 1.2 }
        const sizes: RoadSize[] = ['local', 'mid', 'major'] // small roads underneath, big roads on top
        const pick = (cat: TrafficRun['category'], size: RoadSize) => inDraw.filter((r) => r.category === cat && roadSize(r.highway) === size).map((r) => r.points)
        const add = (lines: Array<Array<[number, number]>>, color: string, weight: number, opacity: number) => {
          if (lines.length > 0) next.addLayer(L.polyline(lines, { ...style, color, weight, opacity }))
        }
        // 1. thin, soft green on every road (no casing) so the whole network reads as covered
        for (const size of sizes) add(pick('green', size), TRAFFIC_CATEGORY_COLOR.green, trafficWeights(zoom, size).green, size === 'major' ? 0.65 : 0.5)
        // 2. soft glow under the heavy stretches
        for (const size of sizes) add(pick('red', size), TRAFFIC_CATEGORY_COLOR.red, trafficWeights(zoom, size).line + 7, 0.2)
        // 3. dark casing under every busy stretch
        for (const size of sizes) for (const cat of ['yellow', 'red'] as const) add(pick(cat, size), CASING_COLOR, trafficWeights(zoom, size).casing, 0.8)
        // 4. coloured lines: yellow, then red on top where they meet
        for (const cat of ['yellow', 'red'] as const) for (const size of sizes) add(pick(cat, size), TRAFFIC_CATEGORY_COLOR[cat], trafficWeights(zoom, size).line, 1)
      }
      next.addTo(this.map)
      const previous = this.group
      this.group = next
      if (previous) previous.remove()
    }

    this.emit(this.statusFor(counts))
  }

  private statusFor(counts: TrafficOverlayStatus['counts']): TrafficOverlayStatus {
    const p = this.loader.progress(this.want)
    const busy = this.loader.isBusy(this.want)
    const tiles = { loaded: p.loaded, total: p.total, failed: p.failed }
    clearTimeout(this.autoRetryTimer)
    if (p.total === 0) return { state: 'ready', message: 'No road data needed for this area', counts, tiles }
    if (busy || (p.loaded + p.failed < p.total)) {
      return { state: 'loading', message: `Loading road traffic… ${p.loaded}/${p.total} map tiles`, counts, tiles }
    }
    if (p.failed > 0) {
      this.scheduleAutoRetry()
      const why = p.lastError ? ` (${p.lastError})` : ''
      if (p.loaded === 0 || counts.total === 0) {
        return { state: 'error', message: `Traffic overlay unavailable: road geometry could not be loaded${why}. Retrying automatically.`, counts, tiles }
      }
      return { state: 'partial', message: `Traffic shown for ${p.loaded}/${p.total} map tiles; the rest could not be loaded${why}. Retrying automatically.`, counts, tiles }
    }
    this.autoRetries = 0
    return { state: 'ready', message: counts.total > 0 ? 'Traffic on roads' : 'No mapped roads in this view', counts, tiles }
  }

  /** Failed tiles are tried again by themselves (cool-downs keep this gentle on the public servers). */
  private scheduleAutoRetry() {
    if (this.autoRetries >= 6 || this.destroyed) return
    this.autoRetryTimer = setTimeout(() => { this.autoRetries += 1; this.refresh() }, 30_000)
  }
}
