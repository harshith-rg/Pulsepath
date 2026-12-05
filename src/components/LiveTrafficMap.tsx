import { useEffect, useRef, useState } from 'react'
import { createLeafletEngine } from './map/leafletEngine'
import { createGoogleEngine, loadGoogleMaps } from './map/googleEngine'
import { DEFAULT_CENTER, type BaseMapType, type MapAction, type MapEngine, type MapFocus, type MapMarker, type MapRoute } from './map/mapTypes'
import { GOOGLE_MAPS_KEY, TRAFFIC_COLORS } from '../services/traffic'

interface Props {
  markers: MapMarker[]
  routes?: MapRoute[]
  focus?: MapFocus | null
  /** changes -> map re-fits to the routes / endpoints */
  fitKey?: string
  height?: number | string
  zoom?: number
  center?: [number, number]
  showTraffic?: boolean
  /** 'roadmap' = Google Maps look (default for the control room), 'hybrid' = satellite */
  mapType?: BaseMapType
  onAction?: (a: MapAction) => void
  className?: string
}

/**
 * Satellite map locked to Bengaluru with a live traffic layer.
 * - With VITE_GOOGLE_MAPS_API_KEY: Google Maps satellite + Google live traffic.
 * - Otherwise: Esri satellite + TomTom live traffic (VITE_TOMTOM_API_KEY) or the
 *   estimated time-of-day traffic overlay.
 */
export default function LiveTrafficMap({
  markers, routes = [], focus = null, fitKey, height = 420, zoom = 11, center = DEFAULT_CENTER,
  showTraffic = true, mapType = 'hybrid', onAction, className = '',
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<MapEngine | null>(null)
  const actionRef = useRef(onAction)
  actionRef.current = onAction
  const [engineVersion, setEngineVersion] = useState(0)
  const [engineName, setEngineName] = useState<'google' | 'leaflet'>(GOOGLE_MAPS_KEY ? 'google' : 'leaflet')
  const [trafficLabel, setTrafficLabel] = useState('')
  const [notice, setNotice] = useState<string | undefined>()
  const [trafficOn, setTrafficOn] = useState(showTraffic)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    let inner: HTMLDivElement | null = null
    const baseOpts = {
      center, zoom, showTraffic: trafficOn, mapType,
      onAction: (a: MapAction) => actionRef.current?.(a),
      onStatus: (s: { trafficLabel: string; notice?: string }) => { if (!cancelled) { setTrafficLabel(s.trafficLabel); setNotice(s.notice) } },
    }
    const mount = (kind: 'google' | 'leaflet') => {
      inner = document.createElement('div')
      inner.style.cssText = 'position:absolute;inset:0'
      host.appendChild(inner)
      engineRef.current = kind === 'google' ? createGoogleEngine(inner, baseOpts) : createLeafletEngine(inner, baseOpts)
      setEngineName(kind)
      setEngineVersion((v) => v + 1)
    }
    if (GOOGLE_MAPS_KEY) {
      loadGoogleMaps()
        .then(() => { if (!cancelled) mount('google') })
        .catch((e: Error) => {
          if (cancelled) return
          mount('leaflet')
          setNotice(`${e.message} - showing the satellite fallback map instead.`)
        })
    } else {
      mount('leaflet')
    }
    return () => {
      cancelled = true
      engineRef.current?.destroy()
      engineRef.current = null
      inner?.remove()
    }
    // the engine is created once; data flows in through the effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => { engineRef.current?.setMarkers(markers) }, [markers, engineVersion])
  useEffect(() => { engineRef.current?.setRoutes(routes) }, [routes, engineVersion])
  useEffect(() => { engineRef.current?.setTraffic(trafficOn) }, [trafficOn, engineVersion])
  useEffect(() => { if (focus) engineRef.current?.focus(focus) }, [focus, engineVersion])
  useEffect(() => { if (fitKey) engineRef.current?.fitToContent() }, [fitKey, engineVersion])

  return (
    <div className={`af-traffic-map ${className}`} style={{ height }}>
      <div ref={hostRef} className="af-traffic-map-host" />
      <div className="af-traffic-legend" role="group" aria-label="Traffic legend">
        <button type="button" className={`af-traffic-toggle ${trafficOn ? 'on' : ''}`} onClick={() => setTrafficOn((v) => !v)} aria-pressed={trafficOn}>
          {trafficOn ? 'Traffic: ON' : 'Traffic: OFF'}
        </button>
        {trafficOn && (
          <>
            <span><i style={{ background: TRAFFIC_COLORS.free }} />Clear</span>
            <span><i style={{ background: TRAFFIC_COLORS.moderate }} />Slow (yellow)</span>
            <span><i style={{ background: TRAFFIC_COLORS.heavy }} />Heavy (red)</span>
            <span><i style={{ background: TRAFFIC_COLORS.severe }} />Standstill</span>
          </>
        )}
        <small>{engineName === 'google' ? 'Google Maps · ' : ''}{trafficLabel}{notice ? ` · ${notice}` : ''}</small>
      </div>
    </div>
  )
}
