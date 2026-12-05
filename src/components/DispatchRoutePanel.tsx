import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import LiveTrafficMap from './LiveTrafficMap'
import { escapeHtml, type MapMarker, type MapRoute } from './map/mapTypes'
import { computeDispatchRoutes, pointAlongPath, TRAFFIC_SOURCE_LABEL, type DispatchRouteResult } from '../services/dispatchRouting'
import { realTrafficConfigured } from '../services/trafficRoute'
import { TRAFFIC_COLORS } from '../services/traffic'
import { calculateDistanceKm } from '../services/emergencyStore'

export interface RoutePoint { lat: number; lng: number; label: string; detail?: string }

/**
 * Shows the Dijkstra-computed shortest and fastest road routes from an ambulance
 * to the emergency on the satellite map (blue route, start and destination pins,
 * red where traffic is heavy).
 */
export default function DispatchRoutePanel({
  ambulance, incident, height = 340, onResult,
}: {
  ambulance: RoutePoint
  incident: RoutePoint
  height?: number
  onResult?: (r: DispatchRouteResult | null) => void
}) {
  const [result, setResult] = useState<DispatchRouteResult | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const silentRef = useRef(false)
  const liveTraffic = realTrafficConfigured()

  useEffect(() => {
    const ctrl = new AbortController()
    let active = true
    const silent = silentRef.current
    silentRef.current = false
    if (!silent) { setLoading(true); setError(''); setResult(null) }
    computeDispatchRoutes(ambulance, incident, ctrl.signal)
      .then((r) => { if (active) { setResult(r); setError(''); onResult?.(r) } })
      .catch((e: unknown) => { if (active && !silent) { setError(e instanceof Error ? e.message : 'Route could not be computed'); onResult?.(null) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; ctrl.abort() }
    // onResult intentionally excluded: callers pass inline callbacks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ambulance.lat, ambulance.lng, incident.lat, incident.lng, attempt])

  // live traffic changes every minute or two: refresh route, ETA and colours quietly
  useEffect(() => {
    if (!liveTraffic) return
    const timer = window.setInterval(() => { silentRef.current = true; setAttempt((n) => n + 1) }, 90_000)
    return () => window.clearInterval(timer)
  }, [liveTraffic])

  const markers = useMemo<MapMarker[]>(() => [
    { id: 'route-start', kind: 'ambulance-route', lat: ambulance.lat, lng: ambulance.lng, title: ambulance.label,
      html: `<div class="map-popup-card"><strong>🚑 ${escapeHtml(ambulance.label)}</strong><p>Start · ${escapeHtml(ambulance.detail || 'Ambulance position')}</p></div>` },
    { id: 'route-dest', kind: 'destination', lat: incident.lat, lng: incident.lng, title: incident.label,
      html: `<div class="map-popup-card"><strong>${escapeHtml(incident.label)}</strong><p>Destination · ${escapeHtml(incident.detail || 'Emergency location')}</p></div>` },
  ], [ambulance.lat, ambulance.lng, ambulance.label, ambulance.detail, incident.lat, incident.lng, incident.label, incident.detail])

  const etaMarker = useMemo<MapMarker | null>(() => {
    if (!result) return null
    const [lat, lng] = pointAlongPath(result.fastest.points, 0.5)
    return { id: 'route-eta', kind: 'eta', lat, lng, title: `${result.fastest.etaMin} min` }
  }, [result])
  const allMarkers = useMemo(() => (etaMarker ? [...markers, etaMarker] : markers), [markers, etaMarker])

  const routes = useMemo<MapRoute[]>(() => {
    if (result) {
      const list: MapRoute[] = []
      if (!result.samePath) list.push({ id: 'shortest', kind: 'shortest', points: result.shortest.points })
      list.push({ id: 'fastest', kind: 'fastest', points: result.fastest.points, segments: result.fastest.segments })
      return list
    }
    if (error) return []
    return []
  }, [result, error, ambulance.lat, ambulance.lng, incident.lat, incident.lng])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  const straightKm = calculateDistanceKm(ambulance.lat, ambulance.lng, incident.lat, incident.lng)
  const fitKey = `${ambulance.lat},${ambulance.lng},${incident.lat},${incident.lng},${result ? result.computedAt : error ? 'x' : 'l'}`

  return (
    <div className="dispatch-route-panel">
      <div className="dispatch-route-stats">
        {loading && <div className="dispatch-route-note">Running Dijkstra on the Bengaluru road network…</div>}
        {error && (
          <div className="dispatch-route-note warn">
            {error}. Showing the straight-line distance ({straightKm.toFixed(1)} km) instead.
            <button type="button" className="dispatch-retry" onClick={retry}>Retry</button>
          </div>
        )}
        {result?.realTrafficError && (
          <div className="dispatch-route-note warn">Live traffic unavailable ({result.realTrafficError}). Showing the modelled traffic estimate instead.</div>
        )}
        {result && (
          <>
            <div className="dispatch-route-card fastest">
              <span className="drc-tag">● FASTEST · blue route</span>
              <strong>{result.fastest.etaMin} min</strong>
              <small>
                {result.fastest.distanceKm.toFixed(1)} km ·{' '}
                {result.realTraffic
                  ? (result.realTraffic.delayMin > 0 ? `${result.realTraffic.delayMin} min traffic delay (free-flow ${result.realTraffic.freeFlowMin} min)` : 'no traffic delay right now')
                  : 'Dijkstra on travel time with traffic'}
              </small>
            </div>
            {result.graphNodes > 0 && <div className="dispatch-route-card shortest">
              <span className="drc-tag">┅ SHORTEST · dashed</span>
              <strong>{result.shortest.distanceKm.toFixed(1)} km</strong>
              <small>{result.samePath ? 'Same road as the fastest route' : `${result.shortest.etaMin} min in current traffic`} · Dijkstra on distance</small>
            </div>}
          </>
        )}
      </div>
      <LiveTrafficMap markers={allMarkers} routes={routes} fitKey={fitKey} height={height} zoom={13} className="dispatch-route-map" />
      {result && (
        <>
          <div className="dispatch-route-legend" aria-label="Route colours">
            <span><i style={{ background: '#1a73e8' }} />Clear road</span>
            <span><i style={{ background: TRAFFIC_COLORS.moderate }} />Slow traffic</span>
            <span><i style={{ background: TRAFFIC_COLORS.heavy }} />Extreme traffic</span>
          </div>
          <p className="dispatch-route-foot">
            {result.graphNodes > 0
              ? <>Dijkstra searched {result.fastest.nodesExpanded.toLocaleString('en-IN')} of {result.graphNodes.toLocaleString('en-IN')} road junctions ({result.graphEdges.toLocaleString('en-IN')} road links, OpenStreetMap) in {result.fastest.computeMs} ms · </>
              : <>Road route from the live traffic provider · </>}
            {TRAFFIC_SOURCE_LABEL[result.trafficSource]}.
            {!result.realTraffic && ' Add a Google Maps or TomTom key in .env for real-time traffic.'}
          </p>
        </>
      )}
    </div>
  )
}
