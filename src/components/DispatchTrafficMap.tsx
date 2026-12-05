import { useMemo } from 'react'
import LiveTrafficMap from './LiveTrafficMap'
import { escapeHtml, type MapMarker, type MapRoute } from './map/mapTypes'
import { pointAlongPath } from '../services/dispatchRouting'
import { nearbyAmbulances, type DispatchSim } from '../services/dispatchSim'
import { TRAFFIC_COLORS } from '../services/traffic'
import './AICallScreen.css'

export interface MapHospital { id: string; name: string; lat: number; lng: number; address?: string; km: number }

/** Maximum zoom when framing emergency + ambulance + hospital. */
const FOLLOW_ZOOM = 17

const fmt = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(6)}° ${v >= 0 ? pos : neg}`

function pathPrefix(points: [number, number][], ratio: number): [number, number][] {
  if (points.length < 2 || ratio <= 0) return []
  if (ratio >= 1) return points
  const lengths = points.slice(1).map((p, i) => { const a = points[i]; const dx = (p[1] - a[1]) * Math.cos((a[0] + p[0]) * Math.PI / 360); const dy = p[0] - a[0]; return Math.hypot(dx, dy) })
  const total = lengths.reduce((a, b) => a + b, 0)
  let target = total * ratio
  const out: [number, number][] = [points[0]]
  for (let i = 0; i < lengths.length; i++) {
    if (target >= lengths[i]) { out.push(points[i + 1]); target -= lengths[i]; continue }
    const f = lengths[i] ? target / lengths[i] : 0
    out.push([points[i][0] + (points[i + 1][0] - points[i][0]) * f, points[i][1] + (points[i + 1][1] - points[i][1]) * f])
    break
  }
  return out
}

const bearing = (a: [number, number], b: [number, number]) => { const r = Math.PI / 180; const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r); const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r); return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360 }

/**
 * Satellite map for the Ambulance Dispatch page: Esri satellite + live traffic (TomTom),
 * the emergency, the hospitals listed on the page, the 10 nearest ambulances, and - once
 * step 3 is ticked - the assigned ambulance, its Dijkstra road route (blue, yellow/red where
 * traffic is slow) and its movement towards the emergency.
 */
export default function DispatchTrafficMap({ pickup, severity, caseLabel, hospitals, recommendedId, sim, cancelled }: {
  pickup: { lat: number; lng: number }
  severity?: string
  caseLabel: string
  hospitals: MapHospital[]
  recommendedId?: string
  sim: DispatchSim
  cancelled?: boolean
}) {
  const plan = sim.plan
  const assignedId = sim.assigned && plan ? plan.ambulance.id : undefined

  const nearby = useMemo(() => nearbyAmbulances(pickup), [pickup.lat, pickup.lng]) // eslint-disable-line react-hooks/exhaustive-deps

  const baseMarkers = useMemo<MapMarker[]>(() => {
    const list: MapMarker[] = [{
      id: 'emergency', kind: 'incident', lat: pickup.lat, lng: pickup.lng, severity, title: `Emergency ${caseLabel}`,
      html: `<div class="map-popup-card"><strong>🚨 Emergency reported here</strong><p>${escapeHtml(caseLabel)}</p><p>${pickup.lat.toFixed(6)}, ${pickup.lng.toFixed(6)}</p></div>`,
    }]
    for (const h of hospitals) {
      list.push({
        id: `hospital-${h.id}`, kind: h.id === recommendedId ? 'hospital-dest' : 'hospital', lat: h.lat, lng: h.lng, title: h.name,
        html: `<div class="map-popup-card"><strong>✚ ${escapeHtml(h.name)}</strong><p>${h.km.toFixed(1)} km from the emergency${h.id === recommendedId ? ' · Recommended hospital' : ''}</p>${h.address ? `<p>${escapeHtml(h.address)}</p>` : ''}</div>`,
      })
    }
    for (const a of nearby) {
      if (a.id === assignedId) continue
      list.push({
        id: `ambulance-${a.id}`, kind: 'ambulance', status: 'Available', lat: a.lat, lng: a.lng, title: a.label,
        html: `<div class="map-popup-card"><strong>🚑 ${escapeHtml(a.label)}</strong><p>${escapeHtml(a.vehicleNumber)} · ${escapeHtml(a.type)}</p><p>${a.km.toFixed(1)} km from the emergency · demo position</p></div>`,
      })
    }
    return list
  }, [pickup.lat, pickup.lng, severity, caseLabel, hospitals, recommendedId, nearby, assignedId])

  const activePath = sim.phase === 'to-hospital' || sim.phase === 'completed' ? sim.hospitalPlan?.points : plan?.points
  const heading = activePath && activePath.length > 1 ? bearing(sim.position ?? activePath[0], pointAlongPath(activePath, Math.min(1, sim.legProgress + 0.003))) : 0

  const markers = useMemo<MapMarker[]>(() => {
    if (!plan || !assignedId || !sim.position) return baseMarkers
    const left = Math.max(1, Math.ceil(sim.remainingEtaMin ?? plan.etaMin))
    const list = [...baseMarkers, {
      id: 'assigned-ambulance', kind: 'ambulance-route' as const, lat: sim.position[0], lng: sim.position[1], heading, title: plan.ambulance.label,
      html: `<div class="map-popup-card"><strong>🚑 ${escapeHtml(plan.ambulance.label)} · assigned</strong><p>${escapeHtml(plan.ambulance.vehicleNumber)} · Driver: ${escapeHtml(plan.ambulance.driverFirstName)}</p></div>`,
    }]
    if (!sim.completed) {
      const active = sim.phase === 'to-hospital' || sim.phase === 'completed' ? sim.hospitalPlan?.points : plan.points
      if (active?.length) { const [etaLat, etaLng] = pointAlongPath(active, Math.min(1, sim.legProgress + 0.5)); list.push({ id: 'assigned-eta', kind: 'eta' as const, lat: etaLat, lng: etaLng, title: `${left} min` }) }
    }
    return list
  }, [baseMarkers, plan, assignedId, sim.position, sim.progress, sim.legProgress, sim.phase, sim.hospitalPlan, sim.remainingEtaMin, sim.arrived, heading])

  const routes = useMemo<MapRoute[]>(() => {
    if (!plan || !assignedId || cancelled) return []
    const second = sim.phase === 'to-hospital' || sim.phase === 'completed'
    const leg = second ? sim.hospitalPlan : null
    const points = leg?.points ?? plan.points
    return [{ id: 'dispatch-route', kind: 'fastest', points, segments: leg?.segments ?? plan.segments, travelledPoints: pathPrefix(points, sim.legProgress) }]
  }, [plan, assignedId, cancelled, sim.phase, sim.hospitalPlan, sim.legProgress])
  // Before the simulation starts the map shows the whole route (fitKey). When it starts, the map
  // zooms in ONCE so that the emergency, the ambulance and the recommended hospital are all in view,
  // as large as they can be, and then stays put (no zooming out, no re-centring on every tick).
  const simRunning = sim.phase !== 'waiting' && Boolean(sim.position)
  const recommended = hospitals.find((h) => h.id === recommendedId) ?? hospitals[0]
  const hospitalEnd = sim.hospitalPlan?.points?.[sim.hospitalPlan.points.length - 1]
  const focus = useMemo(() => {
    if (!simRunning || !plan) return null
    const pts: Array<[number, number]> = [[pickup.lat, pickup.lng], plan.points[0]]
    if (hospitalEnd) pts.push(hospitalEnd)
    else if (recommended) pts.push([recommended.lat, recommended.lng])
    return { lat: pickup.lat, lng: pickup.lng, bounds: pts, zoom: FOLLOW_ZOOM, nonce: pts.length }
  }, [simRunning, plan, pickup.lat, pickup.lng, hospitalEnd?.[0], hospitalEnd?.[1], recommended?.lat, recommended?.lng]) // eslint-disable-line react-hooks/exhaustive-deps
  const fitKey = assignedId && !simRunning ? `${caseLabel}|${assignedId}` : undefined

  const left = sim.remainingEtaMin ?? plan?.etaMin ?? 0
  const journeyLabel = sim.phase === 'completed' ? 'JOURNEY COMPLETED' : sim.phase === 'to-hospital' ? 'AMBULANCE → RECOMMENDED HOSPITAL' : 'AMBULANCE → PATIENT'
  return (
    <aside className="acm-panel" aria-label="Satellite map with live traffic, the emergency, hospitals and ambulances">
      <div className="acm-head">
        <span className="acm-eyebrow">EMERGENCY LOCATION · SATELLITE · LIVE TRAFFIC</span>
        <span className="acm-status acm-status-ok"><i />{assignedId ? (sim.phase === 'to-hospital' ? 'Ambulance on the way to hospital' : sim.phase === 'completed' ? 'Handed over to hospital' : sim.arrived ? 'Ambulance has reached the emergency' : sim.moving ? 'Ambulance on the way' : 'Ambulance assigned · ready to depart') : sim.planState === 'loading' ? 'Finding nearest available ambulance' : 'No ambulance route available'}</span>
      </div>

      <div className="acm-coords" aria-live="polite">
        <div><small>LATITUDE</small><strong>{fmt(pickup.lat, 'N', 'S')}</strong></div>
        <div><small>LONGITUDE</small><strong>{fmt(pickup.lng, 'E', 'W')}</strong></div>
        <div><small>AMBULANCE</small><strong>{plan && assignedId ? `${plan.ambulance.label} · ${plan.ambulance.vehicleNumber}` : sim.planState === 'loading' ? 'Assigning…' : 'Not assigned'}</strong></div>
      </div>

      <div className="acm-map-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '8px 0' }}>
        <button className="acm-sim-btn acm-sim-primary" type="button" onClick={sim.startSimulation} disabled={!sim.plan || cancelled || sim.planState === 'loading'}>Start Simulation</button>
        <button className="acm-sim-btn" type="button" onClick={sim.resetSimulation} disabled={!sim.plan || cancelled}>Reset Simulation</button>
      </div>
      <div className="acm-map-wrap">
        <LiveTrafficMap markers={markers} routes={routes} focus={focus} fitKey={fitKey} height="100%" zoom={14} center={[pickup.lat, pickup.lng]} mapType="hybrid" className="dispatch-traffic-map" />
      </div>

      {sim.planState === 'loading' && <p className="acm-route-summary" role="status">Finding the nearest available ambulance and calculating its road route…</p>}
      {sim.planState === 'none' && <p className="acm-route-summary" role="alert">An ambulance route could not be calculated for this location. Please check the demo road-network data and map configuration.</p>}
      {plan && assignedId && (
        <div className="acm-route-summary" role="status">
          <div><small>{journeyLabel}</small><strong>{(sim.phase === 'to-hospital' || sim.phase === 'completed' ? sim.hospitalPlan?.distanceKm : plan.distanceKm)?.toFixed(1) ?? plan.distanceKm.toFixed(1)} km</strong></div>
          <div><small>{sim.phase === 'patient-pickup' || sim.phase === 'completed' ? 'STATUS' : 'ESTIMATED ARRIVAL'}</small><strong>{sim.phase === 'completed' ? 'Handed over' : sim.phase === 'patient-pickup' ? 'Patient Pickup' : `${Math.max(1, Math.ceil(left))} min`}</strong></div>
          <p aria-live="polite">
            {sim.phase === 'to-hospital' || sim.phase === 'completed' ? 'The same ambulance is following the recommended hospital route.' : `Ambulance ${plan.ambulance.label} (${plan.ambulance.vehicleNumber}) was automatically assigned from ${plan.considered} available units. Its road route was calculated with Dijkstra on the Bengaluru road network.`}{' '}
            {!sim.moving && !sim.arrived && sim.phase === 'waiting' ? 'The ambulance is assigned and waiting at its starting location. Click Start Simulation to animate its journey. ' : ''}
            {sim.phase === 'completed' && sim.hospitalPlan ? `Journey completed · ${(plan.distanceKm + sim.hospitalPlan.distanceKm).toFixed(1)} km total · approximately ${plan.etaMin + sim.hospitalPlan.etaMin} min driving time.` : sim.arrived && sim.phase === 'patient-pickup' ? '🚑 Ambulance has reached the patient. Preparing the hospital journey.' : `${plan.trafficLabel}${plan.trafficLive && plan.trafficDelayMin > 0 ? ` · +${plan.trafficDelayMin} min traffic delay` : ''}.`} Blue = remaining route, green = travelled route, yellow = slow traffic, red = heavy traffic. GPS movement is simulated for demonstration.
          </p>
        </div>
      )}
      <div className="acm-legend">
        <span><i className="acm-dot acm-dot-user" /> Emergency reported here</span>
        <span><i className="acm-dot acm-dot-hospital">✚</i> Hospitals (pins)</span>
        <span><i className="acm-dot acm-dot-ambulance">🚑</i> Ambulances</span>
        <span><i className="acm-dot" style={{ background: TRAFFIC_COLORS.moderate }} /> Slow traffic</span>
        <span><i className="acm-dot" style={{ background: TRAFFIC_COLORS.heavy }} /> Heavy traffic</span>
      </div>

      <div className="acm-lists">
        <div>
          <h4>Hospitals on the map</h4>
          <ul>{hospitals.map((h) => <li key={h.id}><span>{h.name}{h.id === recommendedId ? ' ★' : ''}</span><b>{h.km.toFixed(1)} km</b></li>)}</ul>
        </div>
        <div>
          <h4>Nearby ambulances</h4>
          <ul>{nearby.map((a) => <li key={a.id}><span>{a.label}{a.id === assignedId ? ' · assigned' : ''}</span><b>{a.km.toFixed(1)} km</b></li>)}</ul>
        </div>
      </div>
      <p className="acm-note">Imagery © Esri · Traffic © TomTom. Hospital locations are directory-derived; ambulance positions are synthetic demo locations, not live GPS.</p>
    </aside>
  )
}
