import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './mapStyle.css'
import { BENGALURU_BOUNDS_LEAFLET } from '../../data/bengaluru'
import { BLUE, iconFor, markerSignature, type EngineOptions, type MapEngine, type MapFocus, type MapMarker, type MapRoute } from './mapTypes'
import { TOMTOM_KEY, levelColor, tomtomFlowTileUrl } from '../../services/traffic'
import { TrafficOverlay } from './trafficOverlay'

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services'

function divIcon(m: MapMarker) {
  const s = iconFor(m)
  return { icon: L.divIcon({ className: 'af-map-icon', html: s.svg, iconSize: [s.w, s.h], iconAnchor: [s.ax, s.ay], popupAnchor: [0, -Math.round(s.ay * 0.85)] }), z: s.z }
}

/** Satellite map (Esri imagery + road/place labels) with live (TomTom) or modelled traffic. */
export function createLeafletEngine(container: HTMLElement, opts: EngineOptions): MapEngine {
  const map = L.map(container, {
    center: opts.center,
    zoom: opts.zoom,
    minZoom: 10,
    maxZoom: 19,
    maxBounds: L.latLngBounds(BENGALURU_BOUNDS_LEAFLET),
    maxBoundsViscosity: 0.9,
    preferCanvas: true,
    zoomControl: true,
  })
  L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, { attribution: 'Imagery © Esri, Maxar, Earthstar Geographics', maxZoom: 19, className: 'af-sat-tiles' }).addTo(map)
  // No Esri road-reference layer: it drew a second, offset set of road lines under the traffic
  // overlay, which made the roads look doubled and disconnected.
  L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, className: 'af-label-tiles' }).addTo(map)
  map.createPane('traffic').style.zIndex = '450'
  map.createPane('routes').style.zIndex = '460'

  const markerLayer = L.layerGroup().addTo(map)
  const routeLayer = L.layerGroup().addTo(map)
  const markers = new Map<string, { marker: L.Marker; sig: string; base: string; iconSig: string }>()

  /* -------- traffic -------- */
  // One shared renderer (./trafficOverlay.ts) draws green/yellow/red lines on the real road
  // geometry. With a TomTom key the provider's own live traffic tiles are used instead.
  const ESTIMATED_LABEL = 'Estimated Bengaluru traffic · hotspot-based demo model (not live data)'
  let trafficOn = opts.showTraffic
  let tomtom: L.TileLayer | null = null
  const overlay: TrafficOverlay | null = TOMTOM_KEY
    ? null
    : new TrafficOverlay(map, (traffic) => opts.onStatus({ trafficLabel: traffic.state === 'off' ? 'Traffic layer off' : ESTIMATED_LABEL, traffic }), { enabled: trafficOn })

  function applyTraffic() {
    if (overlay) { overlay.setEnabled(trafficOn); return }
    if (tomtom) { map.removeLayer(tomtom); tomtom = null }
    if (!trafficOn) { opts.onStatus({ trafficLabel: 'Traffic layer off' }); return }
    tomtom = L.tileLayer(tomtomFlowTileUrl(), { pane: 'traffic', maxZoom: 19, opacity: 0.96, attribution: 'Traffic © TomTom' }).addTo(map)
    opts.onStatus({ trafficLabel: 'Live traffic · TomTom' })
  }
  if (!overlay) applyTraffic()

  /* -------- popup actions -------- */
  map.on('popupopen', (e: L.PopupEvent) => {
    const el = e.popup.getElement() as HTMLElement | undefined
    el?.querySelectorAll<HTMLElement>('[data-action]').forEach((node) => {
      node.addEventListener('click', () => opts.onAction({ action: node.dataset.action || '', id: node.dataset.id || '' }))
    })
  })

  const fit = (pts: Array<[number, number]>, maxZoom = 16) => {
    if (pts.length === 0) return
    if (pts.length === 1) { map.setView(pts[0], Math.max(map.getZoom(), 15)); return }
    map.fitBounds(L.latLngBounds(pts), { padding: [48, 48], maxZoom })
  }
  let following = false
  let followPausedUntil = 0
  map.on('dragstart', () => { followPausedUntil = Date.now() + 5000 })
  let lastRoutePts: Array<[number, number]> = []
  let lastEndpoints: Array<[number, number]> = []

  return {
    setMarkers(list) {
      const seen = new Set<string>()
      for (const m of list) {
        seen.add(m.id)
        const sig = markerSignature(m)
        const base = `${m.kind}|${m.status || ''}|${m.severity || ''}|${m.title}|${m.html || ''}`
        const iconSig = `${m.kind}|${m.status || ''}|${m.severity || ''}|${m.heading == null ? '' : Math.round(m.heading / 15) * 15}`
        const existing = markers.get(m.id)
        if (existing && existing.sig === sig) continue
        // Update GPS continuously; rebuild the SVG only when its direction bucket changes.
        if (existing && existing.base === base) {
          existing.marker.setLatLng([m.lat, m.lng])
          if (existing.iconSig !== iconSig) { const next = divIcon(m); existing.marker.setIcon(next.icon); existing.marker.setZIndexOffset(next.z) }
          existing.sig = sig
          existing.iconSig = iconSig
          continue
        }
        if (existing) { markerLayer.removeLayer(existing.marker); markers.delete(m.id) }
        const { icon, z } = divIcon(m)
        const marker = L.marker([m.lat, m.lng], { icon, zIndexOffset: z, title: m.title, keyboard: false })
        if (m.html) marker.bindPopup(m.html, { maxWidth: 320, className: 'af-popup' })
        marker.addTo(markerLayer)
        markers.set(m.id, { marker, sig, base, iconSig })
      }
      markers.forEach((v, id) => { if (!seen.has(id)) { markerLayer.removeLayer(v.marker); markers.delete(id) } })
      lastEndpoints = list.filter((m) => m.kind === 'start' || m.kind === 'ambulance-route' || m.kind === 'destination' || m.kind === 'hospital-dest').map((m) => [m.lat, m.lng] as [number, number])
    },
    setRoutes(routes: MapRoute[]) {
      routeLayer.clearLayers()
      lastRoutePts = []
      const order = { shortest: 0, straight: 0, fastest: 1 } as const
      for (const r of [...routes].sort((a, b) => order[a.kind] - order[b.kind])) {
        if (r.points.length < 2) continue
        lastRoutePts.push(...r.points)
        if (r.kind === 'straight') {
          L.polyline(r.points, { pane: 'routes', color: '#38bdf8', weight: 4, dashArray: '8 8', opacity: 0.9 }).addTo(routeLayer)
        } else if (r.kind === 'shortest') {
          L.polyline(r.points, { pane: 'routes', color: '#e5e7eb', weight: 9, opacity: 0.7 }).addTo(routeLayer)
          L.polyline(r.points, { pane: 'routes', color: '#8b5cf6', weight: 5, opacity: 0.95, dashArray: '2 9', lineCap: 'round' }).addTo(routeLayer)
        } else {
          L.polyline(r.points, { pane: 'routes', color: '#ffffff', weight: 11, opacity: 0.95, lineJoin: 'round' }).addTo(routeLayer)
          L.polyline(r.points, { pane: 'routes', color: BLUE, weight: 7, opacity: 1, lineJoin: 'round' }).addTo(routeLayer)
          for (const s of r.segments || []) {
            if (s.level < 0.3 || s.points.length < 2) continue
            L.polyline(s.points, { pane: 'routes', color: levelColor(s.level), weight: 7, opacity: 1, lineJoin: 'round' }).addTo(routeLayer)
          }
          if (r.travelledPoints && r.travelledPoints.length > 1) L.polyline(r.travelledPoints, { pane: 'routes', color: '#16a34a', weight: 7, opacity: 1, lineJoin: 'round' }).addTo(routeLayer)
        }
      }
    },
    setTraffic(on) { if (on !== trafficOn) { trafficOn = on; applyTraffic() } },
    retryTraffic() { overlay?.retry() },
    focus(f: MapFocus) {
      if (f.bounds && f.bounds.length > 1) {
        following = false
        map.fitBounds(L.latLngBounds(f.bounds), { padding: [70, 70], maxZoom: f.zoom ?? 17, animate: true, duration: 0.9 })
        return
      }
      const targetZoom = f.zoom ?? map.getZoom()
      if (f.follow) {
        // Follow mode: zoom in once, then only pan - never zoom back out on the user.
        if (!following) {
          following = true
          map.setView([f.lat, f.lng], targetZoom, { animate: true, duration: 0.9 })
          return
        }
        if (Date.now() < followPausedUntil) return // the person is dragging the map; let them look around
        map.panTo([f.lat, f.lng], { animate: false })
        return
      }
      following = false
      if (Math.abs(map.getZoom() - targetZoom) > 0.4) map.setView([f.lat, f.lng], targetZoom, { animate: false })
      else map.panTo([f.lat, f.lng], { animate: false })
    },
    fitToContent() { following = false; fit(lastRoutePts.length ? lastRoutePts : lastEndpoints) },
    destroy() {
      overlay?.destroy()
      map.remove()
    },
  }
}
