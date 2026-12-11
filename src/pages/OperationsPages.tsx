import { useCallback, useEffect, useMemo, useState } from 'react'
import { ControlShell } from './ControlRoom'
import { emergencyStore, type AmbulanceUnit, type EmergencyRecord } from '../services/emergencyStore'
import { emergencyCaseToRecord } from '../services/caseAdapter'
import { api } from '../api/client'
import type { EmergencyCase } from '../types/contract'
import { getSocket } from '../realtime/socket'
import DispatchRoutePanel from '../components/DispatchRoutePanel'
import LiveTrafficMap from '../components/LiveTrafficMap'
import { escapeHtml, type MapMarker, type MapRoute } from '../components/map/mapTypes'
import { computeDispatchRoutes, getCachedDispatchRoute, pointAlongPath, type DispatchRouteResult } from '../services/dispatchRouting'
import { useDispatchSimulation } from '../services/dispatchSim'
import { realTrafficConfigured } from '../services/trafficRoute'
import './control-room.css'
import fleetDataset from '../data/bengaluru_ambulances_demo.json'


const completeDemoFleet: AmbulanceUnit[] = (fleetDataset as Array<{id:string;label?:string;vehicleNumber?:string;driver?:string;driverPhone?:string;driverFirstName?:string;lat:number;lng:number;status?:string;type?:string;zone?:string;nearestHospitalName?:string}>).map((a, index) => ({
  id:a.id, label:a.label || a.id, vehicleNumber:a.vehicleNumber || `DEMO-${index+1}`,
  driver:a.driver || a.driverFirstName || `Demo Driver ${index+1}`,
  // Clearly non-callable contact placeholders for a student demonstration.
  driverPhone:`000-000-${String(((index+1)*7919)%10000).padStart(4,'0')}`,
  type:a.type === 'ALS' ? 'Advanced Life Support (ALS)' : a.type === 'BLS' ? 'Basic Life Support (BLS)' : 'Patient Transport',
  status:a.status === 'Offline' ? 'Offline' : a.status === 'On assignment' ? 'On assignment' : 'Available',
  lat:a.lat, lng:a.lng, zone:a.nearestHospitalName ? `Near ${a.nearestHospitalName}` : `${a.lat.toFixed(5)}, ${a.lng.toFixed(5)}`,
}))

const routePrefix = (points: Array<[number, number]>, ratio: number): Array<[number, number]> => {
  if (points.length < 2 || ratio <= 0) return []
  if (ratio >= 1) return points
  const lens = points.slice(1).map((p, i) => Math.hypot((p[1] - points[i][1]) * Math.cos((points[i][0] + p[0]) * Math.PI / 360), p[0] - points[i][0]))
  let remaining = lens.reduce((a, b) => a + b, 0) * ratio
  const out: Array<[number, number]> = [points[0]]
  for (let i = 0; i < lens.length; i++) {
    if (remaining >= lens[i]) { out.push(points[i + 1]); remaining -= lens[i]; continue }
    const f = lens[i] ? remaining / lens[i] : 0
    out.push([points[i][0] + (points[i + 1][0] - points[i][0]) * f, points[i][1] + (points[i + 1][1] - points[i][1]) * f])
    break
  }
  return out
}
const routeBearing = (a: [number, number], b: [number, number]) => {
  const r = Math.PI / 180
  const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r)
  const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r)
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360
}

export function LiveTracking() {
  const [cases, setCases] = useState<EmergencyCase[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedDetails, setSelectedDetails] = useState<EmergencyCase | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try {
      const rows = await api.listControlRoomCases()
      setCases(rows)
      setError('')
      setSelectedId(current => current && rows.some(row => row.id === current) ? current : rows[0]?.id ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load reported emergencies.')
    } finally { setLoading(false) }
  }, [])

  useEffect(() => {
    void refresh()
    const socket = getSocket(null)
    const onRefresh = () => { void refresh() }
    socket.on('case:created', onRefresh)
    socket.on('case:status', onRefresh)
    socket.on('dispatch:offered', onRefresh)
    socket.on('dispatch:accepted', onRefresh)
    socket.on('dispatch:rejected', onRefresh)
    socket.on('dispatch:timeout', onRefresh)
    socket.on('dispatch:reassigned', onRefresh)
    socket.on('hospital:incoming', onRefresh)
    socket.on('connect', refresh)
    const timer = window.setInterval(() => { void refresh() }, 5000)
    return () => {
      socket.off('case:created', onRefresh)
      socket.off('case:status', onRefresh)
      socket.off('dispatch:offered', onRefresh)
      socket.off('dispatch:accepted', onRefresh)
      socket.off('dispatch:rejected', onRefresh)
      socket.off('dispatch:timeout', onRefresh)
      socket.off('dispatch:reassigned', onRefresh)
      socket.off('hospital:incoming', onRefresh)
      socket.off('connect', refresh)
      window.clearInterval(timer)
    }
  }, [refresh])

  const selected = cases.find(item => item.id === selectedId) ?? null
  useEffect(() => {
    if (!selectedId) { setSelectedDetails(null); return }
    let active = true
    api.getControlRoomCase(selectedId).then(item => { if (active) setSelectedDetails(item) }).catch(() => { if (active) setSelectedDetails(selected) })
    return () => { active = false }
  }, [selectedId, selected?.createdAt])
  const detail = selectedDetails?.id === selectedId ? selectedDetails : selected
  const locatedCases = cases.filter(c => Number.isFinite(c.pickup?.lat) && Number.isFinite(c.pickup?.lng))
  // Same simulation as the Ambulance Dispatch page: same ambulance, same route, same movement.
  const sim = useDispatchSimulation({ caseId: selected?.id, pickup: selected?.pickup, createdAt: selected?.createdAt, frozen: selected?.status === 'cancelled', hospital: detail?.hospital ?? selected?.hospital, assignedAmbulance: detail?.ambulance ?? selected?.ambulance, waitForAssignedAmbulance: true })
  const caseClosed = !selected || selected.status === 'cancelled'
  const simLive = !caseClosed && sim.assigned && Boolean(sim.plan)
  const simAmbulance = sim.assigned && sim.plan ? completeDemoFleet.find(unit => unit.id === sim.plan?.ambulance.id) : undefined
  const selectedAmbulance = simAmbulance
  // fallback: a unit assigned manually in this control room (only while the simulation is not driving the case)
  const localRecord = selected ? emergencyStore.getEmergencies().find(e => e.id === selected.id) : undefined
  const trackedUnit: AmbulanceUnit | undefined = simLive ? undefined : (!caseClosed && !sim.completed ? localRecord?.assignedAmbulance ?? undefined : undefined)
  const [liveRoute, setLiveRoute] = useState<DispatchRouteResult | null>(null)
  const [routeError, setRouteError] = useState('')
  const [routeTick, setRouteTick] = useState(0)
  const pickupLat = selected?.pickup?.lat
  const pickupLng = selected?.pickup?.lng
  useEffect(() => {
    // live traffic: refresh route, ETA and colours every 90 s
    if (!realTrafficConfigured()) return
    const timer = window.setInterval(() => setRouteTick(n => n + 1), 90_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!trackedUnit || pickupLat == null || pickupLng == null) { setLiveRoute(null); setRouteError(''); return }
    const ctrl = new AbortController()
    let active = true
    const cached = getCachedDispatchRoute(trackedUnit, { lat: pickupLat, lng: pickupLng })
    if (cached) { setLiveRoute(cached); setRouteError('') } else { setLiveRoute(null) }
    computeDispatchRoutes(trackedUnit, { lat: pickupLat, lng: pickupLng }, ctrl.signal)
      .then(r => { if (active) { setLiveRoute(r); setRouteError('') } })
      .catch((e: unknown) => { if (active) setRouteError(e instanceof Error ? e.message : 'Route could not be computed') })
    return () => { active = false; ctrl.abort() }
  }, [trackedUnit?.id, trackedUnit?.lat, trackedUnit?.lng, pickupLat, pickupLng, routeTick])

  const trackMarkers = useMemo<MapMarker[]>(() => {
    const list: MapMarker[] = locatedCases.map(c => ({
      id: `incident-${c.id}`, kind: 'incident', lat: c.pickup.lat, lng: c.pickup.lng, severity: c.severity,
      title: `${c.id} · ${c.type.replace(/_/g, ' ')}`,
      html: `<div class="map-popup-card"><strong>${escapeHtml(c.id)} · ${escapeHtml(c.type.replace(/_/g, ' '))}</strong><p>${escapeHtml(c.severity.toUpperCase())} · ${escapeHtml(c.reporterName || 'Caller')}</p><p>📍 ${escapeHtml(c.pickup.address || `${c.pickup.lat}, ${c.pickup.lng}`)}</p></div>`,
    }))
    if (trackedUnit) {
      list.push({
        id: 'tracked-ambulance', kind: 'ambulance-route', lat: trackedUnit.lat, lng: trackedUnit.lng, title: trackedUnit.label,
        html: `<div class="map-popup-card"><strong>🚑 ${escapeHtml(trackedUnit.label)}</strong><p>${escapeHtml(trackedUnit.vehicleNumber)} · Driver: ${escapeHtml(trackedUnit.driver)}</p></div>`,
      })
    }
    if (simLive && sim.plan && sim.position) {
      const u = sim.plan.ambulance
      const activePoints = sim.phase === 'to-hospital' || sim.phase === 'completed' ? sim.hospitalPlan?.points ?? sim.plan.points : sim.plan.points
      const ahead = pointAlongPath(activePoints, Math.min(1, sim.legProgress + 0.003))
      const heading = routeBearing(sim.position, ahead)
      list.push({
        id: 'tracked-ambulance', kind: 'ambulance-route', lat: sim.position[0], lng: sim.position[1], heading, title: u.label,
        html: `<div class="map-popup-card"><strong>🚑 ${escapeHtml(u.label)}</strong><p>${escapeHtml(u.vehicleNumber)} · Driver: ${escapeHtml(u.driver)}</p><p>${sim.phase === 'to-hospital' ? 'Heading to recommended hospital' : sim.phase === 'completed' ? 'Handed over to hospital' : 'Heading to patient'}</p></div>`,
      })
      if (!sim.completed) {
        const [lat, lng] = pointAlongPath(activePoints, Math.min(1, sim.legProgress + 0.5))
        list.push({ id: 'tracked-eta', kind: 'eta', lat, lng, title: `${Math.max(1, Math.ceil(sim.remainingEtaMin ?? sim.plan.etaMin))} min` })
      }
    } else if (liveRoute) {
      const [lat, lng] = pointAlongPath(liveRoute.fastest.points, 0.5)
      list.push({ id: 'tracked-eta', kind: 'eta', lat, lng, title: `${liveRoute.fastest.etaMin} min` })
    }
    if (selected?.hospital?.lat != null && selected?.hospital?.lng != null) {
      list.push({ id: 'tracked-hospital', kind: 'hospital', lat: selected.hospital.lat, lng: selected.hospital.lng, title: selected.hospital.name,
        html: `<div class="map-popup-card"><strong>✚ ${escapeHtml(selected.hospital.name)}</strong><p>Recommended hospital</p></div>` })
    }
    return list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cases, trackedUnit, liveRoute, selected?.id, selected?.hospital?.name, simLive, sim.plan, sim.position, sim.progress, sim.phase, sim.hospitalPlan, sim.legProgress, sim.arrived, sim.completed, sim.remainingEtaMin])

  const trackRoutes = useMemo<MapRoute[]>(() => {
    if (simLive && sim.plan) {
      const leg = sim.phase === 'to-hospital' || sim.phase === 'completed' ? sim.hospitalPlan : null
      const points = leg?.points ?? sim.plan.points
      return [{ id: 'live-route', kind: 'fastest', points, segments: leg?.segments ?? sim.plan.segments, travelledPoints: routePrefix(points, sim.legProgress) }]
    }
    if (liveRoute) return [{ id: 'live-route', kind: 'fastest', points: liveRoute.fastest.points, segments: liveRoute.fastest.segments }]
    return []
  }, [simLive, sim.plan, sim.phase, sim.hospitalPlan, sim.legProgress, liveRoute, trackedUnit, pickupLat, pickupLng])
  const trackFocus = useMemo(() => {
    if (simLive && sim.position) {
      const hospitalPoints = sim.hospitalPlan?.points
      const destination = sim.phase === 'to-hospital' || sim.phase === 'completed' ? hospitalPoints?.[hospitalPoints.length - 1] : selected?.pickup ? [selected.pickup.lat, selected.pickup.lng] as [number, number] : undefined
      return { lat: (sim.position[0] + (destination?.[0] ?? sim.position[0])) / 2, lng: (sim.position[1] + (destination?.[1] ?? sim.position[1])) / 2, zoom: 14, nonce: Math.round(sim.legProgress * 1000) }
    }
    return !trackedUnit && pickupLat != null && pickupLng != null ? { lat: pickupLat, lng: pickupLng, zoom: 15, nonce: 1 } : null
  }, [selected?.id, simLive, sim.position?.[0], sim.position?.[1], sim.phase, sim.hospitalPlan, sim.legProgress, trackedUnit?.id, pickupLat, pickupLng])
  const trackFitKey = simLive && sim.plan ? `${selected?.id}|${sim.plan.ambulance.id}` : trackedUnit && liveRoute ? `${selected?.id}|${trackedUnit.id}|${liveRoute.computedAt}` : undefined
  const activeCases = cases.filter(c => !['completed','cancelled'].includes(c.status)).length
  const assignedUnits = cases.filter(c => c.ambulance && !['completed','cancelled'].includes(c.status)).length
  const resolvedToday = cases.filter(c => c.status === 'completed' && new Date(c.createdAt).toDateString() === new Date().toDateString()).length
  const hospitalCount = new Set(cases.filter(c => c.hospital?.id).map(c => c.hospital?.id)).size

  return (
    <ControlShell title="Live Tracking" subtitle={`Every emergency reported so far, with the ambulance route (blue) and ${realTrafficConfigured() ? 'live' : 'estimated'} traffic on the roads (green / yellow / red).`}>
      <section className="cr-metrics cr-live-metrics">
        <div className="cr-metric"><span className="metric-icon mint">🚨</span><div><span>Active emergencies</span><strong>{activeCases}</strong><small>Open cases</small></div></div>
        <div className="cr-metric"><span className="metric-icon blue">🚑</span><div><span>Units assigned</span><strong>{assignedUnits}</strong><small>Linked to active cases</small></div></div>
        <div className="cr-metric"><span className="metric-icon green">✚</span><div><span>Hospitals notified</span><strong>{hospitalCount}</strong><small>Linked case records</small></div></div>
        <div className="cr-metric"><span className="metric-icon blue">✓</span><div><span>Resolved today</span><strong>{resolvedToday}</strong><small>Completed cases</small></div></div>
      </section>
      <div className="cr-section-head">
        <div><h2>Reported emergencies</h2><p>Live feed from the shared AidFlow backend. Select a report to inspect its location and details.</p></div>
        <span className="cr-live-pill"><i /> {cases.length} REPORTS</span>
      </div>
      {error && <div role="alert" className="cr-error-banner">{error}</div>}
      <div className="cr-bottom-grid" style={{ gridTemplateColumns: 'minmax(280px, 0.85fr) minmax(0, 1.6fr)', alignItems: 'start' }}>
        <section className="cr-panel" style={{ maxHeight: 720, overflowY: 'auto' }}>
          <div className="hospital-list-head"><div><h2>Emergency reports</h2><p>{loading ? 'Loading reports…' : `${cases.length} total reports received`}</p></div></div>
          {loading && <p style={{ padding: 18 }}>Loading reported emergencies…</p>}
          {!loading && cases.length === 0 && <div style={{ padding: 22 }}><h3>No emergencies reported yet</h3><p>New user reports will appear here automatically.</p></div>}
          {cases.map(c => (
            <button key={c.id} type="button" onClick={() => setSelectedId(c.id)} className={`cr-report-row cr-live-report-row ${selectedId === c.id ? 'is-selected' : ''}`}>
              <div className="cr-live-report-main">
                <span className="hospital-symbol report-symbol">{c.type === 'cardiac' ? '❤️' : c.type === 'accident' ? '🚗' : c.type === 'fire' ? '🔥' : '🚨'}</span>
                <div className="cr-live-report-copy"><strong>{c.id} <small>{c.severity.toUpperCase()}</small></strong><span>{c.type.replace(/_/g, ' ').toUpperCase()} · {c.reporterName || 'Caller details unavailable'}</span><p><b>Location:</b> {c.pickup.address || `GPS ${c.pickup.lat.toFixed(5)}, ${c.pickup.lng.toFixed(5)}`}</p><p><b>Ambulance:</b> {c.ambulance?.label || 'Awaiting assignment'}</p></div>
              </div>
              <div className="cr-live-report-status"><span className={'cr-status ' + (c.severity === 'critical' ? 'new' : 'info-blue')}><i />{c.severity.toUpperCase()}</span><strong>{c.status.replace(/_/g, ' ')}</strong><small>{new Date(c.createdAt).toLocaleString()}</small></div>
            </button>
          ))}
        </section>
        <section className="cr-panel control-map-panel">
          <div className="hospital-list-head"><div><h2>Live tracking map</h2><p>{selected ? (simLive && sim.plan ? `${sim.plan.ambulance.label} → ${selected.id} · ${sim.phase === 'to-hospital' ? `on the way to hospital · ${Math.max(1, Math.ceil(sim.remainingEtaMin ?? sim.hospitalPlan?.etaMin ?? 1))} min` : sim.phase === 'completed' ? 'handed over to hospital' : sim.arrived ? 'arrived at the emergency' : `${Math.max(1, Math.ceil(sim.remainingEtaMin ?? sim.plan.etaMin))} min to go`} · ${(sim.phase === 'to-hospital' || sim.phase === 'completed' ? sim.hospitalPlan?.distanceKm ?? sim.plan.distanceKm : sim.plan.distanceKm).toFixed(1)} km${sim.plan.trafficLive && sim.plan.trafficDelayMin > 0 ? ` · +${sim.plan.trafficDelayMin} min traffic` : ''}` : trackedUnit ? `${trackedUnit.label} → ${selected.id}${liveRoute ? ` · ${liveRoute.fastest.etaMin} min · ${liveRoute.fastest.distanceKm.toFixed(1)} km${liveRoute.realTraffic && liveRoute.realTraffic.delayMin > 0 ? ` · +${liveRoute.realTraffic.delayMin} min traffic` : ''}` : routeError ? ' · road route unavailable; no straight-line overlay shown' : ' · finding route…'}` : `Focused on ${selected.id} · ${selected.pickup.address || 'GPS coordinates'} · ${caseClosed || sim.completed ? 'case completed, no active route' : 'no ambulance assigned yet'}`) : 'Select a reported emergency to focus the map.'}</p></div><span className="cr-live-pill"><i /> {realTrafficConfigured() ? 'LIVE TRAFFIC' : 'ESTIMATED TRAFFIC'}</span></div>
          <LiveTrafficMap markers={trackMarkers} routes={trackRoutes} focus={trackFocus} fitKey={trackFitKey} height={470} zoom={13} mapType="hybrid" className="live-tracking-map" onAction={() => undefined} />
          {selected && sim.plan && <div className="cr-sim-controls"><button type="button" onClick={sim.startSimulation}>Start Simulation</button><button type="button" onClick={sim.resetSimulation}>Reset Simulation</button></div>}
          {simLive && sim.plan && <p className="dispatch-route-foot" style={{ padding: '0 4px' }}>Blue = route, yellow = slow traffic, red = heavy traffic. {sim.plan.trafficLabel}. Same ambulance and route as the Ambulance Dispatch page; shown until the case is completed.</p>}
          {!simLive && liveRoute && <p className="dispatch-route-foot" style={{ padding: '0 4px' }}>Blue = route, yellow = slow traffic, red = extreme traffic.{liveRoute.realTrafficError ? ` Live traffic unavailable (${liveRoute.realTrafficError}); showing the modelled estimate.` : liveRoute.realTraffic ? ' Updated every 90 seconds from the live traffic provider.' : ' Add a Google Maps or TomTom key in .env for real-time traffic.'}</p>}
          {detail ? <div className="incident-dossier">
            <header className="incident-dossier-head"><div><span className="cr-eyebrow">INCIDENT REPORT</span><h2>{detail.id}</h2><p>{detail.pickup.address || `GPS ${detail.pickup.lat.toFixed(5)}, ${detail.pickup.lng.toFixed(5)}`}</p></div><span className={'cr-status ' + (detail.severity === 'critical' ? 'new' : 'processing')}>{detail.severity.toUpperCase()}</span></header>
            <div className="incident-progress"><div className="incident-progress-step active"><b>01</b><span>Reported</span><small>{new Date(detail.createdAt).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</small></div><div className={'incident-progress-step '+(simAmbulance||detail.ambulance?'active':'')}><b>02</b><span>Ambulance</span><small>{simAmbulance||detail.ambulance ? 'Assigned' : 'Waiting'}</small></div><div className={'incident-progress-step '+(['reached_patient','heading_to_hospital','handed_over','completed'].includes(detail.status)?'active':'')}><b>03</b><span>En route</span><small>{detail.etaMinutes != null ? `${detail.etaMinutes} min ETA` : 'ETA unavailable'}</small></div><div className={'incident-progress-step '+(detail.status==='completed'?'active':'')}><b>04</b><span>At hospital</span><small>{detail.hospital?.name || 'Pending'}</small></div></div>
            <section className="incident-detail-section"><div className="incident-detail-title"><span>REPORT DETAILS</span><b>{detail.type.replace(/_/g,' ').toUpperCase()}</b></div><p className="incident-context">{detail.description || 'No special context provided by caller.'}</p><div className="incident-facts"><div><small>Patients</small><strong>1</strong></div><div><small>Conscious</small><strong>Not provided</strong></div><div><small>Breathing</small><strong>Not provided</strong></div><div><small>Reported by</small><strong>{detail.reporterName || 'Not provided'}</strong></div><div><small>Phone</small><strong>{detail.reporterPhone || 'Not provided'}</strong></div><div><small>Reported</small><strong>{new Date(detail.createdAt).toLocaleString('en-IN')}</strong></div></div></section>
            <section className="incident-detail-section"><div className="incident-detail-title"><span>RESPONSE STATUS</span><b>{detail.status.replace(/_/g,' ').toUpperCase()}</b></div><div className="incident-facts"><div><small>Ambulance</small><strong>{simAmbulance?.label || detail.ambulance?.label || 'Not assigned yet'}</strong></div><div><small>Vehicle</small><strong>{simAmbulance?.vehicleNumber || detail.ambulance?.vehicleNumber || 'Not assigned'}</strong></div><div><small>Driver</small><strong>{simAmbulance?.driver || detail.ambulance?.driverFirstName || 'Pending'}</strong></div><div><small>Driver contact</small><strong>{selectedAmbulance?.driverPhone || 'Not assigned'}</strong></div><div><small>ETA</small><strong>{detail.etaMinutes != null ? `${detail.etaMinutes} min (estimate)` : 'Calculating…'}</strong></div><div><small>Recommended hospital</small><strong>{detail.hospital?.name || 'Pending recommendation'}</strong></div></div></section>
            {selectedAmbulance && <section className="incident-detail-section"><div className="incident-detail-title"><span>DISPATCH ROUTE</span><b>DIJKSTRA · SHORTEST &amp; FASTEST</b></div><DispatchRoutePanel ambulance={{ lat: selectedAmbulance.lat, lng: selectedAmbulance.lng, label: selectedAmbulance.label, detail: `${selectedAmbulance.vehicleNumber} · ${selectedAmbulance.type}` }} incident={{ lat: detail.pickup.lat, lng: detail.pickup.lng, label: `${detail.id} · ${detail.type.replace(/_/g, ' ')}`, detail: detail.pickup.address || 'Reported location' }} height={300} /></section>}
            <section className="incident-detail-section"><div className="incident-detail-title"><span>STATUS HISTORY</span></div>{detail.history?.length ? detail.history.map((h,i)=><p key={`${h.status}-${i}`} className="cr-card-copy">{new Date(h.at).toLocaleString('en-IN')} — {h.status.replace(/_/g,' ')}</p>) : <p className="cr-card-copy">No status updates recorded.</p>}</section>
          </div> : <div style={{ padding: 20 }}><p>Select a report to see its full information and zoom to its exact reported location.</p></div>}
        </section>
      </div>
    </ControlShell>
  )
}

export function DeliveryPatrol() {
  const [fleet, setFleet] = useState<AmbulanceUnit[]>(() => mergeFleet())

  useEffect(() => {
    const sync = () => setFleet(mergeFleet())
    return emergencyStore.subscribe(sync)
  }, [])

  function mergeFleet(): AmbulanceUnit[] {
    const saved = emergencyStore.getFleet()
    const savedById = new Map<string, AmbulanceUnit>(saved.map(unit => [unit.id, unit] as const))
    return completeDemoFleet.map(unit => ({ ...unit, ...(savedById.get(unit.id) || {}) }))
  }

  const updateStatus = (id: string, status: AmbulanceUnit['status']) => {
    const updated = fleet.map((u) => (u.id === id ? { ...u, status } : u))
    emergencyStore.saveFleet(updated)
  }

  const availableCount = fleet.filter((u) => u.status === 'Available').length

  return (
    <ControlShell
      title="Delivery Patrol"
      subtitle="Review every ambulance, its nearby landmark, GPS coordinates and readiness."
    >
      <div className="cr-section-head">
        <div>
          <h2>Ambulance fleet status</h2>
          <p>Interactive demo fleet. Status updates synchronize across all dashboards in real-time.</p>
        </div>
        <span className="cr-live-pill">{availableCount} AVAILABLE</span>
      </div>

      <section className="cr-panel">
        <div className="cr-table-head patrol-head">
          <span>UNIT ID &amp; DRIVER</span>
          <span>CURRENT LOCATION</span>
          <span>UNIT TYPE</span>
          <span>STATUS</span>
          <span>UPDATE STATUS</span>
        </div>
        {fleet.map((u) => (
          <div className="cr-report-row patrol-row" key={u.id}>
            <div className="cr-case">
              <span className="hospital-symbol patrol-vehicle-symbol">🚑</span>
              <div>
                <strong>{u.label}</strong>
                <span>{u.vehicleNumber} · Driver: {u.driver} · Contact: {u.driverPhone} (demo)</span>
              </div>
            </div>
            <div className="patrol-location"><strong>{u.zone}</strong><small>GPS {u.lat.toFixed(5)}, {u.lng.toFixed(5)}</small></div>
            <div>
              <span className="fleet-type-tag" style={{ fontSize: '11px', background: '#1e334d', color: '#7dd3fc', padding: '3px 8px', borderRadius: '4px' }}>
                {u.type}
              </span>
            </div>
            <div>
              <span
                className={
                  'cr-status ' +
                  (u.status === 'Available'
                    ? 'completed'
                    : u.status === 'Offline'
                      ? 'new'
                      : 'processing')
                }
              >
                <i />
                {u.status}
              </span>
            </div>
            <div>
              <select
                value={u.status}
                onChange={(e) => updateStatus(u.id, e.target.value as AmbulanceUnit['status'])}
              >
                <option value="Available">Available</option>
                <option value="On assignment">On assignment</option>
                <option value="Offline">Offline</option>
              </select>
            </div>
          </div>
        ))}
      </section>
      <div className="hospital-data-note">
        Ambulance coordinates and nearby landmarks are synthetic demonstration data, not live GPS tracking.
      </div>
    </ControlShell>
  )
}

export function AlertsPage() {
  const [reports, setReports] = useState<EmergencyRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try {
      const rows = await api.listControlRoomCases()
      setReports(rows.map(emergencyCaseToRecord))
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load alerts.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => {
    void refresh()
    const socket = getSocket(null)
    socket.on('case:created', refresh)
    socket.on('case:status', refresh)
    const timer = window.setInterval(() => { void refresh() }, 15000)
    return () => { socket.off('case:created', refresh); socket.off('case:status', refresh); window.clearInterval(timer) }
  }, [refresh])
  const newCount = reports.filter((r) => r.status === 'NEW').length
  const processingCount = reports.filter((r) => ['ACKNOWLEDGED', 'AMBULANCE ASSIGNED', 'DISPATCHED', 'PATIENT PICKED UP'].includes(r.status)).length
  const completedCount = reports.filter((r) => r.status === 'COMPLETED').length
  return (
    <ControlShell title="Alerts & Reported Emergencies" subtitle="Live incident register synchronized with the User emergency-reporting page.">
      <section className="cr-metrics alert-case-metrics">
        <div className="cr-metric"><span className="metric-icon mint">＋</span><div><span>New cases</span><strong>{newCount}</strong><small>Awaiting response</small></div></div>
        <div className="cr-metric"><span className="metric-icon amber">◷</span><div><span>Processing</span><strong>{processingCount}</strong><small>Being coordinated</small></div></div>
        <div className="cr-metric"><span className="metric-icon green">✓</span><div><span>Completed</span><strong>{completedCount}</strong><small>Resolved cases</small></div></div>
        <div className="cr-metric"><span className="metric-icon blue">▤</span><div><span>Total reports</span><strong>{reports.length}</strong><small>All received reports</small></div></div>
      </section>
      {error && <div role="alert" className="cr-error-banner">{error}</div>}
      <section className="cr-panel alerts-register"><div className="hospital-list-head"><div><h2>Emergency alerts register</h2><p>All reported incidents received from the user emergency page</p></div><span className="cr-live-pill">{reports.length} RECORDS</span></div><div className="alerts-register-scroll"><table className="alerts-register-table"><thead><tr><th>Incident</th><th>Emergency type</th><th>Reported by</th><th>Latitude</th><th>Longitude</th><th>Time</th><th>Status</th><th>Severity</th><th>Location</th></tr></thead><tbody>{reports.map(r=><tr key={r.id}><td><strong>{r.id}</strong></td><td><span className="alert-type-cell">{r.typeId==='poisoning'?'☣️':r.typeEmoji} {r.typeLabel}</span></td><td>{r.caller.name||'Not provided'}</td><td>{r.location.lat.toFixed(5)}</td><td>{r.location.lng.toFixed(5)}</td><td>{r.timeString}</td><td>{r.status}</td><td><span className={'cr-status '+(r.severity==='Critical'?'new':'processing')}>{r.severity}</span></td><td>{r.location.address||'GPS location'}</td></tr>)}</tbody></table>{!loading&&reports.length===0&&<p className="cr-empty">No emergency reports have been received yet.</p>}{loading&&<p className="cr-empty">Loading reports…</p>}</div></section>
    </ControlShell>
  )
}
