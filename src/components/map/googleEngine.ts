/* eslint-disable @typescript-eslint/no-explicit-any */
import { BENGALURU_BOUNDS } from '../../data/bengaluru'
import { GOOGLE_MAPS_KEY, levelColor } from '../../services/traffic'
import { BLUE, iconFor, markerSignature, type EngineOptions, type MapEngine, type MapFocus, type MapMarker, type MapRoute } from './mapTypes'

declare global {
  interface Window { google?: any; __afGoogleReady?: () => void; gm_authFailure?: () => void }
}

let loader: Promise<void> | null = null
let authFailed = false

/** Loads the Google Maps JavaScript API once. Rejects when the key is rejected. */
export function loadGoogleMaps(): Promise<void> {
  if (authFailed) return Promise.reject(new Error('Google Maps key was rejected'))
  if (window.google?.maps?.Map) return Promise.resolve()
  if (loader) return loader
  loader = new Promise<void>((resolve, reject) => {
    window.gm_authFailure = () => { authFailed = true; reject(new Error('Google Maps key was rejected')) }
    window.__afGoogleReady = () => resolve()
    const s = document.createElement('script')
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_MAPS_KEY)}&v=weekly&callback=__afGoogleReady`
    s.async = true
    s.onerror = () => { loader = null; reject(new Error('Google Maps could not be loaded')) }
    document.head.appendChild(s)
  })
  return loader
}

const svgUrl = (svg: string) => 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg)

/**
 * Google Maps satellite (hybrid = imagery + road names) with Google's own live
 * TrafficLayer: the same green/orange/red traffic you see in Google Maps.
 */
export function createGoogleEngine(container: HTMLElement, opts: EngineOptions): MapEngine {
  const g = window.google.maps
  const map = new g.Map(container, {
    center: { lat: opts.center[0], lng: opts.center[1] },
    zoom: opts.zoom,
    minZoom: 10,
    mapTypeId: opts.mapType ?? 'hybrid',
    tilt: 0,
    streetViewControl: false,
    fullscreenControl: true,
    mapTypeControl: true,
    restriction: { latLngBounds: { north: BENGALURU_BOUNDS.north, south: BENGALURU_BOUNDS.south, east: BENGALURU_BOUNDS.east, west: BENGALURU_BOUNDS.west }, strictBounds: false },
    clickableIcons: false,
    gestureHandling: 'greedy',
  })
  const trafficLayer = new g.TrafficLayer({ autoRefresh: true })
  if (opts.showTraffic) trafficLayer.setMap(map)
  opts.onStatus({ trafficLabel: opts.showTraffic ? 'Live traffic · Google Maps' : 'Traffic layer off' })

  const info = new g.InfoWindow()
  const markers = new Map<string, { marker: any; sig: string; base: string; iconSig: string }>()
  let routeShapes: any[] = []
  let followingG = false
  let lastRoutePts: Array<[number, number]> = []
  let lastEndpoints: Array<[number, number]> = []
  const ll = (p: [number, number]) => ({ lat: p[0], lng: p[1] })

  const openInfo = (m: MapMarker, marker: any) => {
    const el = document.createElement('div')
    el.innerHTML = m.html || ''
    el.querySelectorAll<HTMLElement>('[data-action]').forEach((node) => {
      node.addEventListener('click', () => opts.onAction({ action: node.dataset.action || '', id: node.dataset.id || '' }))
    })
    info.setContent(el)
    info.open({ map, anchor: marker })
  }

  const fit = (pts: Array<[number, number]>) => {
    if (pts.length === 0) return
    if (pts.length === 1) { map.setCenter(ll(pts[0])); map.setZoom(Math.max(map.getZoom() || 11, 15)); return }
    const b = new g.LatLngBounds()
    pts.forEach((p) => b.extend(ll(p)))
    map.fitBounds(b, 56)
  }

  return {
    setMarkers(list) {
      const seen = new Set<string>()
      for (const m of list) {
        seen.add(m.id)
        const sig = markerSignature(m)
        const existing = markers.get(m.id)
        const base = `${m.kind}|${m.status || ''}|${m.severity || ''}|${m.title}|${m.html || ''}`
        const iconSig = `${m.kind}|${m.status || ''}|${m.severity || ''}|${m.heading == null ? '' : Math.round(m.heading / 15) * 15}`
        if (existing && existing.sig === sig) continue
        const s = iconFor(m)
        if (existing && existing.base === base) {
          existing.marker.setPosition({ lat: m.lat, lng: m.lng })
          if (existing.iconSig !== iconSig) existing.marker.setIcon({ url: svgUrl(s.svg), scaledSize: new g.Size(s.w, s.h), anchor: new g.Point(s.ax, s.ay) })
          existing.sig = sig
          existing.iconSig = iconSig
          continue
        }
        if (existing) existing.marker.setMap(null)
        const marker = new g.Marker({
          position: { lat: m.lat, lng: m.lng }, map, title: m.title, zIndex: s.z,
          icon: { url: svgUrl(s.svg), scaledSize: new g.Size(s.w, s.h), anchor: new g.Point(s.ax, s.ay) },
        })
        if (m.html) marker.addListener('click', () => openInfo(m, marker))
        markers.set(m.id, { marker, sig, base, iconSig })
      }
      markers.forEach((v, id) => { if (!seen.has(id)) { v.marker.setMap(null); markers.delete(id) } })
      lastEndpoints = list.filter((m) => m.kind === 'start' || m.kind === 'ambulance-route' || m.kind === 'destination' || m.kind === 'hospital-dest').map((m) => [m.lat, m.lng] as [number, number])
    },
    setRoutes(routes: MapRoute[]) {
      routeShapes.forEach((s) => s.setMap(null))
      routeShapes = []
      lastRoutePts = []
      const line = (pts: Array<[number, number]>, o: Record<string, unknown>) => {
        const pl = new g.Polyline({ path: pts.map(ll), map, geodesic: false, clickable: false, ...o })
        routeShapes.push(pl)
      }
      const order = { shortest: 0, straight: 0, fastest: 1 } as const
      for (const r of [...routes].sort((a, b) => order[a.kind] - order[b.kind])) {
        if (r.points.length < 2) continue
        lastRoutePts.push(...r.points)
        if (r.kind === 'straight') {
          line(r.points, { strokeOpacity: 0, zIndex: 20, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#38bdf8', scale: 3 }, offset: '0', repeat: '14px' }] })
        } else if (r.kind === 'shortest') {
          line(r.points, { strokeColor: '#e5e7eb', strokeOpacity: 0.7, strokeWeight: 9, zIndex: 20 })
          line(r.points, { strokeOpacity: 0, zIndex: 21, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#8b5cf6', scale: 3 }, offset: '0', repeat: '12px' }] })
        } else {
          line(r.points, { strokeColor: '#ffffff', strokeOpacity: 0.95, strokeWeight: 11, zIndex: 30 })
          line(r.points, { strokeColor: BLUE, strokeOpacity: 1, strokeWeight: 7, zIndex: 31 })
          for (const s of r.segments || []) {
            if (s.level < 0.3 || s.points.length < 2) continue
            line(s.points, { strokeColor: levelColor(s.level), strokeOpacity: 1, strokeWeight: 7, zIndex: 32 })
          }
          if (r.travelledPoints && r.travelledPoints.length > 1) line(r.travelledPoints, { strokeColor: '#16a34a', strokeOpacity: 1, strokeWeight: 7, zIndex: 35 })
        }
      }
    },
    setTraffic(on) {
      trafficLayer.setMap(on ? map : null)
      opts.onStatus({ trafficLabel: on ? 'Live traffic · Google Maps' : 'Traffic layer off' })
    },
    retryTraffic() { /* Google draws its own live traffic layer; nothing to reload */ },
    focus(f: MapFocus) {
      if (f.bounds && f.bounds.length > 1) { followingG = false; fit(f.bounds); return }
      map.panTo({ lat: f.lat, lng: f.lng })
      // follow mode: set the zoom once, then only pan so the person's own zoom is respected
      if (f.follow) { if (!followingG) { followingG = true; map.setZoom(f.zoom ?? 17) } } else { followingG = false; map.setZoom(f.zoom ?? 15) }
    },
    fitToContent() { followingG = false; fit(lastRoutePts.length ? lastRoutePts : lastEndpoints) },
    destroy() {
      markers.forEach((v) => v.marker.setMap(null))
      routeShapes.forEach((s) => s.setMap(null))
      trafficLayer.setMap(null)
      info.close()
      g.event.clearInstanceListeners(map)
    },
  }
}
