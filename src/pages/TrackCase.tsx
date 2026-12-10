import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, ApiException } from '../api/client'
import {
  ACTIVE_STATUSES,
  EMERGENCY_TYPES,
  type CaseStatus,
  type EmergencyCase,
  type Hospital,
} from '../types/contract'
import './ReportEmergency.css'
import './states.css'
import { ControlShell } from './ControlRoom'
import DispatchTrafficMap, { type MapHospital } from '../components/DispatchTrafficMap'
import { STEP_MS, useDispatchSimulation } from '../services/dispatchSim'
import './TrackCase.css'
import './control-room.css'
import { bengaluruAllHospitals } from '../data/bengaluru'

const ORDER: CaseStatus[] = [
  'waiting',
  'offered',
  'assigned',
  'en_route',
  'reached_patient',
  'heading_to_hospital',
  'handed_over',
  'completed',
]

const STEP_TEXT: { status: CaseStatus; title: string; desc: string }[] = [
  {
    status: 'waiting',
    title: 'Request received',
    desc: 'Your request is saved with the case ID above',
  },
  {
    status: 'offered',
    title: 'Contacting nearest ambulance',
    desc: 'Looking for an available ambulance',
  },
  {
    status: 'assigned',
    title: 'Ambulance assigned',
    desc: 'A driver has accepted your request',
  },
  {
    status: 'en_route',
    title: 'Ambulance on the way',
    desc: 'Stay where you are and keep your phone nearby',
  },
  {
    status: 'reached_patient',
    title: 'Ambulance has reached you',
    desc: 'The crew is with you',
  },
  {
    status: 'heading_to_hospital',
    title: 'Heading to hospital',
    desc: 'You are being taken to the hospital',
  },
  {
    status: 'handed_over',
    title: 'Handed over to hospital',
    desc: 'The hospital team has taken over',
  },
  {
    status: 'completed',
    title: 'Ambulance arrival confirmed',
    desc: 'The dispatch workflow is complete',
  },
]

const HEAD: Record<
  CaseStatus,
  { icon: string; title: string; sub: string }
> = {
  waiting: {
    icon: '🔎',
    title: 'Finding an ambulance',
    sub: 'Looking for the nearest available ambulance',
  },
  offered: {
    icon: '📡',
    title: 'Contacting an ambulance',
    sub: 'Waiting for the driver to respond',
  },
  assigned: {
    icon: '🚑',
    title: 'Ambulance assigned',
    sub: 'A driver has accepted your request',
  },
  en_route: {
    icon: '🚑',
    title: 'Ambulance is on the way',
    sub: 'Stay where you are and keep your phone nearby',
  },
  reached_patient: {
    icon: '📍',
    title: 'Ambulance has reached you',
    sub: 'The crew is with you now',
  },
  heading_to_hospital: {
    icon: '🏥',
    title: 'On the way to the hospital',
    sub: 'You are being taken for care',
  },
  handed_over: {
    icon: '✅',
    title: 'Handed over to the hospital',
    sub: 'The hospital team has taken over',
  },
  completed: {
    icon: '✅',
    title: 'Ambulance arrival confirmed',
    sub: 'Arrival status confirmed in the demo workflow',
  },
  cancelled: {
    icon: '✖',
    title: 'Request cancelled',
    sub: 'This request was cancelled',
  },
}

const distanceKm = (a: {lat:number; lng:number}, b: {lat:number; lng:number}) => {
  const rad = (n: number) => n * Math.PI / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(h))
}

// Bundled Bengaluru hospitals: available instantly, no network round-trip.
const localHospitals: Hospital[] = bengaluruAllHospitals.map((h) => ({
  id: h.id, name: h.name, lat: h.lat, lng: h.lng, address: h.address || undefined,
  phone: h.phone || undefined, category: h.category || undefined, capacityStatus: 'unknown' as const,
}))

// Nearest `count` hospitals to a point, computed once per pickup (single pass, no full sort).
function nearestHospitals(list: Hospital[], pickup: { lat: number; lng: number }, count = 6) {
  const top: { h: Hospital; km: number }[] = []
  for (const h of list) {
    if (!Number.isFinite(h.lat) || !Number.isFinite(h.lng)) continue
    const km = distanceKm(pickup, h)
    if (top.length < count || km < top[top.length - 1].km) {
      let i = top.length
      while (i > 0 && top[i - 1].km > km) i--
      top.splice(i, 0, { h, km })
      if (top.length > count) top.pop()
    }
  }
  return top
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })

export default function TrackCase() {
  const { caseId } = useParams<{ caseId: string }>()

  const [data, setData] = useState<EmergencyCase | null>(null)
  const [apiHospitals, setApiHospitals] = useState<Hospital[]>([])
  const [error, setError] = useState<Error | null>(null)
  const [attempt, setAttempt] = useState(0)

  const [copied, setCopied] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [reason, setReason] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(
    null
  )
  const [preAlertMessage, setPreAlertMessage] = useState('')
  const preAlertKeys = useRef(new Set<string>())

  // Route transitions can preserve the previous page's scroll position in an SPA.
  // Always start the dispatch page at its heading after navigation.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
  }, [caseId])

  // Live updates for this case. Cleans up when leaving the page.
  useEffect(() => {
    if (!caseId) return
    setData(null)
    setError(null)
    const stop = api.subscribeCase(
      caseId,
      (c) => {
        setData(c)
        setError(null)
      },
      (e) => setError(e)
    )
    return stop
  }, [caseId, attempt])

  useEffect(() => {
    let alive = true
    // Background fetch only: it must never delay the hospital list, which is shown from bundled data.
    api.listHospitals().then((items) => {
      if (alive) setApiHospitals(items)
    }).catch(() => {
      if (alive) setApiHospitals([])
    })
    return () => { alive = false }
  }, [])

  // Automatic dispatch: steps tick every 2.5 s, the nearest ambulance is assigned (Dijkstra) when
  // step 3 ticks and drives along the traffic-aware road route when step 4 ticks.
  const pickupLat = data?.pickup?.lat
  const pickupLng = data?.pickup?.lng
  const nearest = useMemo(() => {
    if (pickupLat == null || pickupLng == null) return []
    const pickup = { lat: pickupLat, lng: pickupLng }
    // Real backend records (if any) take priority; otherwise the bundled list is used straight away.
    const source = apiHospitals.length > 0 ? apiHospitals : localHospitals
    return nearestHospitals(source, pickup)
  }, [apiHospitals, pickupLat, pickupLng])
  const nearbyHospitals = useMemo(() => nearest.map((n) => n.h), [nearest])
  const mapHospitals = useMemo<MapHospital[]>(() => {
    if (pickupLat == null || pickupLng == null) return []
    const pickup = { lat: pickupLat, lng: pickupLng }
    const list: MapHospital[] = nearest.map(({ h, km }) => ({ id: h.id, name: h.name, lat: h.lat, lng: h.lng, address: h.address, km }))
    const rec = data?.hospital
    if (rec && Number.isFinite(rec.lat) && Number.isFinite(rec.lng) && !list.some((h) => h.id === rec.id)) {
      list.push({ id: rec.id, name: rec.name, lat: rec.lat, lng: rec.lng, address: rec.address, km: distanceKm(pickup, rec) })
    }
    return list
  }, [nearest, pickupLat, pickupLng, data?.hospital?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const recommendedHospital = data?.hospital ?? (mapHospitals[0] ? nearbyHospitals.find((h) => h.id === mapHospitals[0].id) : undefined)
  const sim = useDispatchSimulation({
    caseId: data?.id,
    pickup: data?.pickup,
    createdAt: data?.createdAt,
    frozen: data?.status === 'cancelled',
    hospital: recommendedHospital,
  })

  const autoStartedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!data || data.status === 'cancelled') return
    const acceptedByBackend = [
      'assigned',
      'en_route',
      'reached_patient',
      'heading_to_hospital',
      'handed_over',
      'completed',
    ].includes(data.status)
    if (
      acceptedByBackend &&
      !sim.moving &&
      !sim.completed &&
      sim.planState === 'ready' &&
      autoStartedRef.current !== data.id
    ) {
      autoStartedRef.current = data.id
      sim.startSimulation()
    }
  }, [data?.id, data?.status, sim.moving, sim.completed, sim.planState, sim.startSimulation])

  // The dispatch page uses a client-side ambulance simulation. Persist its
  // assignment + selected hospital through the backend so the Control Room
  // can load the same durable pre-alert from PostgreSQL.
  useEffect(() => {
    if (!data || data.status === 'cancelled' || !sim.assigned || !sim.plan || !recommendedHospital) return
    const key = `${data.id}:${recommendedHospital.id || recommendedHospital.name}`
    if (preAlertKeys.current.has(key)) return
    preAlertKeys.current.add(key)
    setPreAlertMessage('Sending hospital pre-alert…')
    void api.createHospitalPreAlert({
      caseCode: data.id,
      emergencyType: data.type,
      severity: data.severity,
      patientName: data.reporterName,
      patientPhone: data.reporterPhone,
      description: data.description,
      pickupAddress: data.pickup.address,
      pickupLat: data.pickup.lat,
      pickupLng: data.pickup.lng,
      ambulanceLabel: sim.plan.ambulance.label,
      ambulanceVehicleNumber: sim.plan.ambulance.vehicleNumber,
      ambulanceId: sim.plan.ambulance.id,
      hospitalName: recommendedHospital.name,
      hospitalAddress: recommendedHospital.address,
      hospitalPhone: recommendedHospital.phone,
      etaMinutes: sim.plan.etaMin,
    }).then(() => {
      setPreAlertMessage(`Hospital pre-alert sent to ${recommendedHospital.name}.`)
    }).catch((err) => {
      preAlertKeys.current.delete(key)
      setPreAlertMessage(`Pre-alert could not be saved: ${err instanceof Error ? err.message : 'Please retry.'}`)
      console.error('Could not save hospital pre-alert:', err)
    })
  }, [data?.id, data?.type, data?.severity, data?.reporterName, data?.reporterPhone, data?.description, data?.pickup?.address, data?.pickup?.lat, data?.pickup?.lng, data?.status, sim.assigned, sim.plan?.ambulance.id, sim.plan?.etaMin, recommendedHospital?.id, recommendedHospital?.name])

  const copyId = async () => {
    if (!data) return
    try {
      await navigator.clipboard.writeText(data.id)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard blocked: the ID is still visible on screen */
    }
  }

  const doCancel = async () => {
    if (!data || cancelling) return
    setCancelling(true)
    setCancelError(null)
    try {
      const updated = await api.cancelCase(data.id, reason)
      setData(updated)
      setConfirming(false)
    } catch (e) {
      setCancelError(
        e instanceof Error
          ? e.message
          : 'Could not cancel. Please try again.'
      )
    } finally {
      setCancelling(false)
    }
  }

  // ---------- loading / error / not found ----------
  if (!data) {
    const notFound =
      error instanceof ApiException && error.code === 'NOT_FOUND'
    return (
      <ControlShell title="Ambulance dispatch" subtitle="Track emergency response progress and nearby care facilities." showNav={false}>
      <div className="er-page er-page-embedded">
        <main className="er-main">
          <div className="er-layout er-dispatch-layout" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(360px, 420px)' }}>
            <div className="er-card">
              {!error && (
                <div className="er-sending" role="status">
                  <div className="er-pulse">🚨</div>
                  <p>Loading your case…</p>
                </div>
              )}

              {error && notFound && (
                <div className="af-center">
                  <h2>Case not found</h2>
                  <p>
                    We could not find case {caseId}. Check the
                    link, or report a new emergency.
                  </p>
                  <Link className="af-primary" to="/emergency">
                    Report an emergency
                  </Link>
                </div>
              )}

              {error && !notFound && (
                <div className="af-center">
                  <h2>Could not load this case</h2>
                  <p>{error.message}</p>
                  <button
                    type="button"
                    className="af-link-btn"
                    onClick={() => setAttempt((a) => a + 1)}
                  >
                    Retry
                  </button>
</div>
              )}
            </div>
          </div>
        </main>
      </div>
      </ControlShell>
    )
  }

  // ---------- case view ----------
  const cancelled = data.status === 'cancelled'
  const backendIdx = ORDER.indexOf(data.status)
  const backendAccepted = backendIdx >= 2
  const backendTicked =
    data.status === 'completed'
      ? STEP_TEXT.length
      : backendIdx >= 2
        ? backendIdx + 1
        : 1 // Request received is always done once case exists; Contacting ambulance is active
  const ticked = cancelled
    ? sim.ticked
    : !backendAccepted
      ? backendTicked
      : Math.max(backendTicked, sim.ticked)
  const finished = cancelled || data.status === 'completed' || sim.completed
  const typeInfo = EMERGENCY_TYPES.find((t) => t.id === data.type)

  // Which workflow status is current: prefer real backend status once accepted, or simulation progression.
  const viewStatus: CaseStatus = cancelled
    ? 'cancelled'
    : !backendAccepted
      ? data.status
      : STEP_TEXT[Math.min(STEP_TEXT.length - 1, Math.max(0, ticked - 1))].status
  const canCancel = !cancelled && !finished && ACTIVE_STATUSES.includes(viewStatus)
  const head = HEAD[viewStatus]

  const lastReal =
    [...data.history]
      .reverse()
      .find((h) => h.status !== 'cancelled')?.status ?? 'waiting'
  const lastIdx = ORDER.indexOf(lastReal)

  // Step i is ticked once done; the next one is "active".
  const stepState = (i: number): 'done' | 'active' | '' => {
    if (cancelled) return i <= lastIdx ? 'done' : ''
    if (i < ticked) return 'done'
    if (i === ticked) return 'active'
    return ''
  }

  const stepTime = (i: number): number | undefined => {
    const stepStatus = STEP_TEXT[i]?.status
    const histEntry = data.history.find((h) => h.status === stepStatus)
    if (histEntry) return new Date(histEntry.at).getTime()
    if (i === 0) return new Date(data.createdAt).getTime()
    if (i < ticked) return sim.tickAt(i)
    if (i === ticked) return sim.tickAt(i - 1)
    return undefined
  }

  const etaLeftMin = sim.assigned && sim.remainingEtaMin != null ? Math.max(sim.arrived ? 0 : 1, Math.ceil(sim.remainingEtaMin)) : undefined
  const simAmbulance = sim.assigned && sim.plan ? sim.plan.ambulance : undefined

  return (
    <ControlShell title="Ambulance dispatch" subtitle="Track emergency response progress and nearby care facilities." showNav={false}>
    <div className="er-page er-page-embedded">
      <main className="er-main">
        <div className="er-layout er-dispatch-layout" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(360px, 420px)' }}>
          <div className="er-card">
            <div className="er-dispatch">
              <h1 className="dispatch-page-title">Ambulance Dispatch Information</h1>

              {ticked >= 4 && !cancelled && (
                <section className="af-response-initiated" role="status" aria-live="polite">
                  <div className="af-response-check" aria-hidden="true">✓</div>
                  <h2>Emergency Response Initiated!</h2>
                  <p>All dispatch steps have completed. Your ambulance is on the way.</p>
                  <Link className="af-response-button" to="/emergency">
                    Report Another Emergency
                  </Link>
                </section>
              )}

              {error && (
                <div className="af-warn" role="status">
                  Connection problem — showing the last known
                  status and retrying…
                </div>
              )}

              <div className="er-dispatch-head">
                <div
                  className="er-dispatch-icon"
                  style={
                    cancelled
                      ? {
                          background: 'rgba(225,29,46,0.15)',
                          borderColor: '#e11d2e',
                        }
                      : undefined
                  }
                >
                  {head.icon}
                </div>
                <div>
                  <h2>{head.title}</h2>
                  <p>{head.sub}</p>
                </div>
              </div>

              <div className="af-meta">
                <span>Case ID</span>
                <code>{data.id}</code>
                <button
                  type="button"
                  className="af-link-btn"
                  style={{ marginTop: 0 }}
                  onClick={copyId}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <span className={`af-badge ${data.severity}`}>
                  {data.severity}
                </span>
                {typeInfo && <span>{typeInfo.label}</span>}
              </div>
              {cancelled && (
                <div className="af-info">
                  Cancelled
                  {data.cancelReason
                    ? ` — reason: ${data.cancelReason}`
                    : ''}
                  .
                </div>
              )}

              {/* TIMELINE */}
              <div className="er-timeline">
                {STEP_TEXT.map((s, i) => {
                  const state = stepState(i)
                  const at = stepTime(i)
                  const travelling = !cancelled && i === 4 && state === 'active'
                  const remainingMs = sim.stepRemainingMs ?? STEP_MS
                  const secondsLeft = Math.max(0, remainingMs / 1000)
                  return (
                    <div
                      key={s.status}
                      className={`er-tl-item ${state}`}
                    >
                      <div className="dot">
                        {state === 'done' ? '✓' : ''}
                      </div>
                      <div className="txt">
                        <div className="t">
                          {s.title}
                          {at !== undefined && state !== '' && (
                            <span className="af-time">
                              {fmtTime(new Date(at).toISOString())}
                            </span>
                          )}
                        </div>
                        <div className="d">{s.desc}</div>
                        {state === 'active' && !travelling && !cancelled && (
                          <div className="af-step-confirm">
                            <span>Stage timer · {secondsLeft.toFixed(1)}s</span>
                            <i><b style={{ width: `${Math.min(100, Math.max(0, ((STEP_MS - remainingMs) / STEP_MS) * 100))}%` }} /></i>
                          </div>
                        )}
                        {travelling && (
                          <div className="af-step-confirm">
                            <span>{sim.assigned ? `Ambulance travelling · ${etaLeftMin ?? 0} min to go` : 'Calculating the ambulance route…'}</span>
                            <i><b style={{ width: `${Math.round(sim.progress * 100)}%` }} /></i>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}

                {cancelled && (
                  <div className="er-tl-item done">
                    <div className="dot">✕</div>
                    <div className="txt">
                      <div className="t">
                        Cancelled
                        <span className="af-time">
                          {fmtTime(
                            data.history[data.history.length - 1].at
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* INFO */}
              <div className="er-info-grid">
                <div className="er-info-box">
                  <div className="k">Emergency reported by</div>
                  <div className="v small">{data.reporterName}</div>
                  <div className="af-note">Contact: <strong>{data.reporterPhone}</strong></div>
                </div>
                <div className="er-info-box">
                  <div className="k">Estimated arrival</div>
                  <div className="v eta">
                    {etaLeftMin !== undefined
                      ? (sim.arrived ? 'Arrived' : `~${etaLeftMin} min`)
                      : data.etaMinutes !== undefined
                        ? `~${data.etaMinutes} min`
                        : '—'}
                  </div>
                  <div className="af-note">
                    {sim.plan && sim.assigned
                      ? `Road route calculated with Dijkstra · ${sim.plan.trafficLabel}.`
                      : 'Estimate only until an ambulance is assigned.'}
                  </div>
                </div>

                <div className="er-info-box">
                  <div className="k">Ambulance That Accepted Your Request</div>
                  {simAmbulance ? (
                    <>
                      <div className="v small">
                        🚑 {simAmbulance.label} · {simAmbulance.vehicleNumber}
                        <span className="af-badge test">Demo ambulance</span>
                      </div>
                      <div className="af-note">
                        Driver: <strong>{simAmbulance.driverFirstName}</strong>
                      </div>
                      <div className="af-accepted-status">
                        <span aria-hidden="true">✓</span> Request accepted — ambulance assigned
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="v small">No ambulance has accepted yet</div>
                      <div className="af-note">The accepted ambulance and driver will appear here when assignment is confirmed.</div>
                    </>
                  )}
                </div>

                <div
                  className="er-info-box"
                  style={{ gridColumn: '1 / -1' }}
                >
                  <div className="k">Recommended hospital</div>
                  {data.hospital ? (
                    <>
                      <div className="v small">
                        {data.hospital.name}
                      </div>
                      {data.hospital.address && (
                        <div className="af-note">
                          {data.hospital.address}
                        </div>
                      )}
                      {data.hospitalReason && (
                        <div className="af-note">
                          {data.hospitalReason}
                        </div>
                      )}
                      {data.hospital.capacityStatus ===
                        'unknown' && (
                        <div className="af-note">
                          Bed availability: unknown
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="v small">
                      Not recommended yet
                    </div>
                  )}
                </div>
              </div>
              {preAlertMessage && <div className="af-note" role="status" aria-live="polite">{preAlertMessage}</div>}
              <div className="er-safety-line">Student project demo — dispatch and ambulance statuses are simulated.</div>

              {/* CANCEL */}
              {canCancel && !confirming && (
                <button
                  type="button"
                  className="er-cancel-req"
                  onClick={() => {
                    setConfirming(true)
                    setCancelError(null)
                  }}
                >
                  Cancel this request
                </button>
              )}

              {canCancel && confirming && (
                <div className="af-confirm">
                  <p>
                    Cancel this request? The ambulance will no
                    longer be sent to you.
                  </p>
                  <textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Reason (optional)"
                    aria-label="Reason for cancelling"
                  />
                  {cancelError && (
                    <div
                      className="af-field-error"
                      role="alert"
                    >
                      {cancelError}
                    </div>
                  )}
                  <div className="af-confirm-row">
                    <button
                      type="button"
                      disabled={cancelling}
                      onClick={() => setConfirming(false)}
                    >
                      Keep request
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={cancelling}
                      onClick={doCancel}
                    >
                      {cancelling
                        ? 'Cancelling…'
                        : cancelError
                          ? 'Retry cancel'
                          : 'Yes, cancel'}
                    </button>
                  </div>
                </div>
              )}

              {finished && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: 16 }}>
                  <Link
                    className="af-primary"
                    to="/emergency"
                    style={{
                      textAlign: 'center',
                      display: 'block',
                      padding: 12,
                      borderRadius: 10,
                      background: '#e11d2e',
                      color: '#fff',
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    {cancelled ? '📞 Start New AI Emergency Call' : 'Report another emergency'}
                  </Link>
                  {cancelled && (
                    <Link
                      className="af-link-btn"
                      to="/emergency/accessibility"
                      style={{
                        textAlign: 'center',
                        display: 'block',
                        padding: 10,
                        borderRadius: 10,
                        border: '1px solid rgba(148, 163, 184, 0.35)',
                        textDecoration: 'none',
                      }}
                    >
                      Report New Emergency (Accessible Form)
                    </Link>
                  )}
                </div>
              )}
            </div>
          </div>
          <aside className="er-side dispatch-hospital-sidebar">
            <section className="er-side-card">
              <div className="er-side-head">
                <span aria-hidden="true">🏥</span>
                <h3>Nearby hospitals</h3>
              </div>
              <p className="er-loc-status">Hospitals near the reported location, sorted by distance.</p>
              {data.pickup && nearbyHospitals.length > 0 ? (
                <div className="dispatch-hospital-list">
                  {nearest
                    .map(({ h: hospital, km: distance }) => {
                      const eta = Math.max(1, Math.round(distance / 30 * 60))
                      return (
                        <div className="dispatch-hospital-item" key={hospital.id}>
                          <div className="dispatch-hospital-title-row">
                            <div className="dispatch-hospital-logo" aria-hidden="true">
                              <svg viewBox="0 0 48 48" role="img" focusable="false">
                                <path d="M9 40V14h30v26M17 14V7h14v7M5 40h38" />
                                <path d="M21 20h6v6h6v6h-6v6h-6v-6h-6v-6h6z" className="hospital-logo-cross" />
                                <path d="M14 18h3m14 0h3M14 35h3m14 0h3" />
                              </svg>
                            </div>
                            <div className="dispatch-hospital-name-wrap">
                              <strong>{hospital.name}</strong>
                              <span className="dispatch-hospital-label">Nearby hospital</span>
                            </div>
                          </div>
                          {hospital.address && <span className="dispatch-hospital-address">{hospital.address}</span>}
                          <div className="dispatch-hospital-meta">
                            <span><span aria-hidden="true">📍 </span>{distance.toFixed(1)} km away</span>
                            <span><span aria-hidden="true">🕒 </span>Est. {eta} min</span>
                          </div>
                          {data.hospital?.id === hospital.id && <span className="dispatch-capacity" style={{ borderColor: '#16a34a', color: '#15803d', fontWeight: 800 }}>★ Recommended for this emergency</span>}
                          <span className="dispatch-capacity">Capacity: {hospital.capacityStatus || 'unknown'}</span>
                          {hospital.phone && <a className="dispatch-hospital-call" href={`tel:${hospital.phone}`}>☎ Call {hospital.phone}</a>}
                        </div>
                      )
                    })}
                </div>
              ) : (
                <p className="af-note">Nearby hospital data is not available in this demo.</p>
              )}
              {data.hospitalReason && <p className="dispatch-estimate-note"><strong>Hospital recommendation:</strong> {data.hospitalReason}</p>}
              <p className="dispatch-estimate-note">Hospital travel times are rough distance-based estimates, not confirmed hospital availability.</p>
            </section>
          </aside>
        </div>

        {data.pickup && (
          <section className="dispatch-satellite-section" aria-label="Emergency satellite map">
            <h2>Emergency location · Satellite view</h2>
            <p>Reported location, estimated traffic on the roads, recommended hospitals and the nearest ambulances. An ambulance is assigned automatically and drives to the emergency along the road route.</p>
            <DispatchTrafficMap
              pickup={{ lat: data.pickup.lat, lng: data.pickup.lng }}
              severity={data.severity}
              caseLabel={data.id}
              hospitals={mapHospitals}
              recommendedId={recommendedHospital?.id}
              sim={sim}
              cancelled={cancelled}
            />
          </section>
        )}

        <p className="er-bottom-note">
          AidFlow college project — demo dispatch workflow with simulated data.
        </p>
      </main>
    </div>
    </ControlShell>
  )
}
