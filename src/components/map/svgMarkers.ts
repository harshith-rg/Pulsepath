import L from 'leaflet'

export interface SvgMarkerSpec {
  svg: string
  w: number
  h: number
  ax: number
  ay: number
  z: number
}

/**
 * Custom SVG Ambulance Marker:
 * - Circular deep-blue background with white outer border & subtle drop shadow
 * - White geometric ambulance silhouette (body, windshield, wheels)
 * - Clearly visible red medical cross
 */
export function buildAmbulanceSvg(options?: {
  variant?: 'fleet' | 'active'
  status?: string
  heading?: number | null
}): SvgMarkerSpec {
  const isActive = options?.variant === 'active'
  const size = isActive ? 44 : 34
  const half = size / 2
  const outerRing = isActive
    ? `<circle cx="22" cy="22" r="21" fill="#1d4ed8" fill-opacity="0.24"/>`
    : ''

  const statusLower = (options?.status || '').toLowerCase()
  const statusDotColor =
    statusLower === 'available'
      ? '#10b981'
      : statusLower === 'offline'
        ? '#64748b'
        : '#f59e0b'

  const statusBadge =
    !isActive && options?.status
      ? `<circle cx="35.5" cy="8.5" r="4.5" fill="${statusDotColor}" stroke="#ffffff" stroke-width="1.6"/>`
      : ''

  const rotation =
    isActive && options?.heading != null && Number.isFinite(options.heading)
      ? Math.round(options.heading / 15) * 15
      : 0

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 44 44" style="filter:drop-shadow(0 2px 5px rgba(15,23,42,0.45));overflow:visible;">
  ${outerRing}
  <circle cx="22" cy="22" r="17.5" fill="#1e3a8a" stroke="#ffffff" stroke-width="2.6"/>
  <g transform="rotate(${rotation} 22 22)">
    <!-- White ambulance silhouette -->
    <path d="M9.5 16.5 C9.5 14.8 10.8 13.5 12.5 13.5 L25.5 13.5 C27.2 13.5 28.4 14.3 29.4 15.8 L31.8 19.6 L33.2 20.3 C34.1 20.8 34.5 21.6 34.5 22.6 L34.5 26.2 C34.5 27.1 33.8 27.8 32.9 27.8 L31.6 27.8 A3.4 3.4 0 0 1 24.8 27.8 L18.4 27.8 A3.4 3.4 0 0 1 11.6 27.8 L11 27.8 C10.2 27.8 9.5 27.1 9.5 26.2 Z" fill="#ffffff"/>
    <!-- Windshield cutout -->
    <path d="M25.6 15.2 L27.9 15.2 L30.1 19.1 L25.6 19.1 Z" fill="#1e3a8a"/>
    <!-- Wheel rims -->
    <circle cx="15" cy="27.8" r="2.5" fill="#1e3a8a" stroke="#ffffff" stroke-width="1.2"/>
    <circle cx="28.2" cy="27.8" r="2.5" fill="#1e3a8a" stroke="#ffffff" stroke-width="1.2"/>
    <!-- Red medical cross -->
    <rect x="16.6" y="16.3" width="2.8" height="7.4" rx="0.6" fill="#dc2626"/>
    <rect x="14.3" y="18.6" width="7.4" height="2.8" rx="0.6" fill="#dc2626"/>
  </g>
  ${statusBadge}
</svg>`

  return {
    svg,
    w: size,
    h: size,
    ax: half,
    ay: half,
    z: isActive ? 1150 : 650,
  }
}

/**
 * Custom SVG Hospital Marker:
 * - Circular teal/emerald-green background with white outer border & subtle drop shadow
 * - White geometric hospital building silhouette
 * - Clearly visible red medical cross
 */
export function buildHospitalSvg(options?: {
  variant?: 'directory' | 'recommended'
}): SvgMarkerSpec {
  const isRecommended = options?.variant === 'recommended'
  const size = isRecommended ? 42 : 30
  const half = size / 2
  const bgColor = isRecommended ? '#059669' : '#0f766e'
  const halo = isRecommended
    ? `<circle cx="22" cy="22" r="21" fill="#10b981" fill-opacity="0.28"/>`
    : ''

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 44 44" style="filter:drop-shadow(0 2px 5px rgba(15,23,42,0.42));overflow:visible;">
  ${halo}
  <circle cx="22" cy="22" r="17.5" fill="${bgColor}" stroke="#ffffff" stroke-width="2.6"/>
  <!-- White hospital building silhouette -->
  <rect x="11" y="17.5" width="5.2" height="12.5" rx="1" fill="#ffffff"/>
  <rect x="27.8" y="17.5" width="5.2" height="12.5" rx="1" fill="#ffffff"/>
  <rect x="16.8" y="12.5" width="10.4" height="17.5" rx="1.4" fill="#ffffff"/>
  <rect x="10" y="29.5" width="24" height="2.1" rx="0.8" fill="#ffffff"/>
  <!-- Side windows & door -->
  <rect x="12.5" y="19.5" width="2.2" height="2.2" rx="0.4" fill="${bgColor}"/>
  <rect x="12.5" y="23.5" width="2.2" height="2.2" rx="0.4" fill="${bgColor}"/>
  <rect x="29.3" y="19.5" width="2.2" height="2.2" rx="0.4" fill="${bgColor}"/>
  <rect x="29.3" y="23.5" width="2.2" height="2.2" rx="0.4" fill="${bgColor}"/>
  <rect x="20.4" y="24.5" width="3.2" height="5" rx="0.5" fill="${bgColor}"/>
  <!-- Red medical cross on central tower -->
  <rect x="20.7" y="14.4" width="2.6" height="7" rx="0.5" fill="#dc2626"/>
  <rect x="18.5" y="16.6" width="7" height="2.6" rx="0.5" fill="#dc2626"/>
</svg>`

  return {
    svg,
    w: size,
    h: size,
    ax: half,
    ay: half,
    z: isRecommended ? 1000 : 420,
  }
}

export function createAmbulanceDivIcon(options?: {
  variant?: 'fleet' | 'active'
  status?: string
  heading?: number | null
}): L.DivIcon {
  const spec = buildAmbulanceSvg(options)
  return L.divIcon({
    className: 'af-svg-marker',
    html: spec.svg,
    iconSize: [spec.w, spec.h],
    iconAnchor: [spec.ax, spec.ay],
    popupAnchor: [0, -Math.round(spec.ay * 0.85)],
  })
}

export function createHospitalDivIcon(options?: {
  variant?: 'directory' | 'recommended'
}): L.DivIcon {
  const spec = buildHospitalSvg(options)
  return L.divIcon({
    className: 'af-svg-marker',
    html: spec.svg,
    iconSize: [spec.w, spec.h],
    iconAnchor: [spec.ax, spec.ay],
    popupAnchor: [0, -Math.round(spec.ay * 0.85)],
  })
}
