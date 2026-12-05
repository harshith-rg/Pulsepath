import { BENGALURU_CENTER } from '../../data/bengaluru'
import type { TrafficOverlayStatus } from './trafficOverlay'
import { buildAmbulanceSvg, buildHospitalSvg } from './svgMarkers'

export type MarkerKind = 'hospital' | 'ambulance' | 'ambulance-route' | 'eta' | 'incident' | 'start' | 'destination' | 'hospital-dest'

export interface MapMarker {
  id: string
  kind: MarkerKind
  lat: number
  lng: number
  title: string
  /** popup HTML (already escaped by the caller; use escapeHtml) */
  html?: string
  /** ambulance: Available | On assignment | Offline */
  status?: string
  /** incident: critical | high | moderate ... */
  severity?: string
  /** direction of travel in degrees clockwise from north */
  heading?: number
}

export type RouteKind = 'fastest' | 'shortest' | 'straight'

export interface MapRoute {
  id: string
  kind: RouteKind
  points: Array<[number, number]>
  /** fastest routes: per-segment congestion (0..1) painted over the blue line */
  segments?: Array<{ points: Array<[number, number]>; level: number }>
  /** already-travelled prefix of the active route */
  travelledPoints?: Array<[number, number]>
}

export interface MapFocus {
  lat: number
  lng: number
  zoom?: number
  nonce?: number
  /**
   * Follow mode (ambulance simulation): the first call zooms in to `zoom` with a short animation,
   * later calls only pan, so the map keeps whatever zoom the person chose and never zooms back out.
   */
  follow?: boolean
  /** Fit all of these points in view (emergency + ambulance + hospital); `zoom` is then the maximum zoom. */
  bounds?: Array<[number, number]>
}

export type MapAction = { action: string; id: string }

export type BaseMapType = 'roadmap' | 'hybrid'

export interface EngineOptions {
  /** Google engine only: roadmap = the normal Google Maps look, hybrid = satellite + labels */
  mapType?: BaseMapType
  center: [number, number]
  zoom: number
  showTraffic: boolean
  onAction: (a: MapAction) => void
  onStatus: (s: { trafficLabel: string; notice?: string; traffic?: TrafficOverlayStatus }) => void
}

export interface MapEngine {
  setMarkers(markers: MapMarker[]): void
  setRoutes(routes: MapRoute[]): void
  setTraffic(on: boolean): void
  /** reload failed traffic road data (no-op for engines with provider-drawn traffic) */
  retryTraffic(): void
  focus(f: MapFocus): void
  fitToContent(): void
  destroy(): void
}

export const DEFAULT_CENTER = BENGALURU_CENTER

export function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

export const BLUE = '#1a73e8'

const PIN_PATH = 'M14 1C7 1 2 6.2 2 12.8c0 8.7 12 24.2 12 24.2s12-15.5 12-24.2C26 6.2 21 1 14 1z'

export interface IconSpec { svg: string; w: number; h: number; ax: number; ay: number; z: number }

const severityColour = (s?: string) => {
  const v = (s || '').toLowerCase()
  return v === 'critical' ? '#dc2626' : v === 'high' ? '#f97316' : '#eab308'
}

/** SVG icon for a marker kind (works for both Leaflet divIcons and Google Marker icons). */
export function iconFor(m: Pick<MapMarker, 'kind' | 'status' | 'severity' | 'heading'> & { title?: string }): IconSpec {
  switch (m.kind) {
    case 'hospital':
      return buildHospitalSvg({ variant: 'directory' })
    case 'hospital-dest':
      return buildHospitalSvg({ variant: 'recommended' })
    case 'destination':
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="46" viewBox="0 0 28 38"><path d="${PIN_PATH}" fill="${BLUE}" stroke="#fff" stroke-width="2"/><circle cx="14" cy="13" r="5" fill="#fff"/></svg>`,
        w: 34, h: 46, ax: 17, ay: 45, z: 1000,
      }
    case 'start':
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="14" fill="${BLUE}" fill-opacity=".28"/><circle cx="15" cy="15" r="8" fill="${BLUE}" stroke="#fff" stroke-width="3.5"/></svg>`,
        w: 30, h: 30, ax: 15, ay: 15, z: 1000,
      }
    case 'ambulance':
      return buildAmbulanceSvg({ variant: 'fleet', status: m.status })
    case 'ambulance-route':
      return buildAmbulanceSvg({ variant: 'active', heading: m.heading })
    case 'eta': {
      // Google-Maps style travel-time bubble sitting on the route ("7 min")
      const label = escapeHtml(m.title ?? '')
      const w = Math.max(54, 20 + label.length * 8.5)
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="30" viewBox="0 0 ${w} 30"><rect x="1" y="1" width="${w - 2}" height="28" rx="8" fill="${BLUE}" stroke="#fff" stroke-width="2"/><text x="${w / 2}" y="20" text-anchor="middle" font-size="14" font-weight="700" fill="#fff" font-family="system-ui,sans-serif">${label}</text></svg>`,
        w, h: 30, ax: w / 2, ay: 15, z: 900,
      }
    }
    case 'incident':
    default:
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" fill="${severityColour(m.severity)}" fill-opacity=".3"/><circle cx="18" cy="18" r="11" fill="${severityColour(m.severity)}" stroke="#fff" stroke-width="3"/><text x="18" y="23" text-anchor="middle" font-size="14" font-weight="900" fill="#fff" font-family="system-ui,sans-serif">!</text></svg>`,
        w: 36, h: 36, ax: 18, ay: 18, z: 800,
      }
  }
}

export const markerSignature = (m: MapMarker) =>
  `${m.kind}|${m.lat}|${m.lng}|${m.status || ''}|${m.severity || ''}|${m.title}|${m.html || ''}|${m.heading == null ? '' : Math.round(m.heading / 15) * 15}`
