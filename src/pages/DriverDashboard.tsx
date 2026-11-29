import React, { useEffect, useState, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  api,
  getStoredToken,
  setStoredToken,
  type DispatchOfferDetails,
  type DriverAmbulanceInfo,
  type UserProfile,
  type RouteEstimate,
} from '../api/client'
import {
  type EmergencyCase,
  type CaseStatus,
  EMERGENCY_TYPES,
} from '../types/contract'
import { onSocketEvent, joinCaseRoom, leaveCaseRoom, subscribeConnectionState } from '../realtime/socket'
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './DriverDashboard.css'
import Logo from '../components/Logo'

// Custom Leaflet DivIcons
const ambulanceMarkerIcon = L.divIcon({
  className: 'driver-map-amb-pin',
  html: '<div style="background:#0284c7;border:2px solid #fff;border-radius:50%;width:34px;height:34px;display:flex;align-items:center;justify-content:center;font-size:18px;box-shadow:0 0 10px rgba(2,132,199,0.7)">🚑</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
})

const patientMarkerIcon = L.divIcon({
  className: 'driver-map-patient-pin',
  html: '<div style="background:#dc2626;border:2px solid #fff;border-radius:50%;width:34px;height:34px;display:flex;align-items:center;justify-content:center;font-size:18px;box-shadow:0 0 10px rgba(220,38,38,0.7);animation:pulse 1.5s infinite">🚨</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
})

const hospitalMarkerIcon = L.divIcon({
  className: 'driver-map-hospital-pin',
  html: '<div style="background:#059669;border:2px solid #fff;border-radius:50%;width:34px;height:34px;display:flex;align-items:center;justify-content:center;font-size:18px;box-shadow:0 0 10px rgba(5,150,105,0.7)">🏥</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
})

function MapBoundsController({ points }: { points: [number, number][] }) {
  const map = useMap()
  useEffect(() => {
    if (points.length > 0) {
      const validPoints = points.filter(
        ([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0
      )
      if (validPoints.length === 1) {
        map.setView(validPoints[0], 14)
      } else if (validPoints.length > 1) {
        map.fitBounds(L.latLngBounds(validPoints), { padding: [40, 40], maxZoom: 15 })
      }
    }
  }, [points, map])
  return null
}

const DEMO_DRIVERS = [
  { id: 1, email: 'driver1@aidflow.demo', label: 'AMB-01 (ALS Cardiac)', plate: 'DEMO-0001' },
  { id: 2, email: 'driver2@aidflow.demo', label: 'AMB-02 (ALS Trauma)', plate: 'DEMO-0002' },
  { id: 3, email: 'driver3@aidflow.demo', label: 'AMB-03 (BLS Rapid)', plate: 'DEMO-0003' },
  { id: 4, email: 'driver4@aidflow.demo', label: 'AMB-04 (Pediatric)', plate: 'DEMO-0004' },
  { id: 5, email: 'driver5@aidflow.demo', label: 'AMB-05 (ALS Mobile)', plate: 'DEMO-0005' },
  { id: 6, email: 'driver6@aidflow.demo', label: 'AMB-06 (BLS Transit)', plate: 'DEMO-0006' },
  { id: 7, email: 'driver7@aidflow.demo', label: 'AMB-07 (ALS Critical)', plate: 'DEMO-0007' },
  { id: 8, email: 'driver8@aidflow.demo', label: 'AMB-08 (BLS Patrol)', plate: 'DEMO-0008' },
  { id: 9, email: 'driver9@aidflow.demo', label: 'AMB-09 (ALS Responder)', plate: 'DEMO-0009' },
  { id: 10, email: 'driver10@aidflow.demo', label: 'AMB-10 (BLS Suburban)', plate: 'DEMO-0010' },
  { id: 11, email: 'driver11@aidflow.demo', label: 'AMB-11 (ALS Cardiac)', plate: 'DEMO-0011' },
  { id: 12, email: 'driver12@aidflow.demo', label: 'AMB-12 (ALS Highway)', plate: 'DEMO-0012' },
]

export default function DriverDashboard() {
  const [user, setUser] = useState<UserProfile | null>(null)
  const [authChecking, setAuthChecking] = useState(true)
  const [loginEmail, setLoginEmail] = useState('driver1@aidflow.demo')
  const [loginPassword, setLoginPassword] = useState('')

  // Operational State
  const [ambulance, setAmbulance] = useState<DriverAmbulanceInfo | null>(null)
  const [pendingOffer, setPendingOffer] = useState<DispatchOfferDetails | null>(null)
  const [activeCase, setActiveCase] = useState<EmergencyCase | null>(null)
  const [countdown, setCountdown] = useState<number>(0)
  const [routeLine, setRouteLine] = useState<RouteEstimate | null>(null)

  // Feedback & Action controls
  const [actionLoading, setActionLoading] = useState(false)
  const [statusNote, setStatusNote] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [lastHeartbeat, setLastHeartbeat] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('Traffic delay / unreachable')
  const [showRejectModal, setShowRejectModal] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'connecting' | 'disconnected'>('disconnected')
  const [altHospitals, setAltHospitals] = useState<any[]>([])
  const [showAlts, setShowAlts] = useState(false)
  const [loadingAlts, setLoadingAlts] = useState(false)

  // Check initial authentication
  useEffect(() => {
    const checkAuth = async () => {
      setAuthChecking(true)
      const token = getStoredToken()
      if (token) {
        try {
          const res = await api.me()
          if (res.user.role === 'driver' || res.user.role === 'admin') {
            setUser(res.user)
          } else {
            setUser(null)
          }
        } catch {
          setUser(null)
        }
      } else {
        setUser(null)
      }
      setAuthChecking(false)
    }
    checkAuth()
  }, [])

  // Poll driver requests
  const fetchDriverState = async () => {
    if (!user) return
    try {
      const data = await api.getDriverRequests()
      if (data.ambulance) {
        setAmbulance(data.ambulance)
      }
      setPendingOffer(data.pendingOffer)
      setActiveCase(data.activeCase)
      setErrorMessage(null)
    } catch (err: any) {
      console.debug('Driver request poll:', err.message)
    }
  }

  // Socket and Polling subscriptions
  useEffect(() => {
    if (!user) return

    fetchDriverState()
    const unsubConn = subscribeConnectionState(setConnectionStatus)

    // Fast-path Socket.IO events
    const unsubOffered = onSocketEvent('dispatch:offered', (data) => {
      console.log('Socket dispatch:offered received:', data)
      fetchDriverState()
      setSuccessMessage('🚨 New emergency dispatch offer received!')
    })

    const unsubAccepted = onSocketEvent('dispatch:accepted', (data) => {
      console.log('Socket dispatch:accepted received:', data)
      fetchDriverState()
    })

    const unsubStatus = onSocketEvent('case:status', (data) => {
      console.log('Socket case:status received:', data)
      fetchDriverState()
    })

    // Resilient 3-second heartbeat polling
    const pollInterval = window.setInterval(fetchDriverState, 3000)

    // Automated 30-second GPS telemetry heartbeat so vehicle never goes stale
    const heartbeatInterval = window.setInterval(async () => {
      try {
        const ping = await api.sendDriverHeartbeat()
        if (ping.lastLocationAt) {
          setLastHeartbeat(new Date(ping.lastLocationAt).toLocaleTimeString())
        }
      } catch (e) {
        console.debug('Auto heartbeat:', e)
      }
    }, 30000)

    return () => {
      window.clearInterval(pollInterval)
      window.clearInterval(heartbeatInterval)
      unsubConn()
      unsubOffered()
      unsubAccepted()
      unsubStatus()
    }
  }, [user])

  // Countdown timer for pending offer
  useEffect(() => {
    if (!pendingOffer) {
      setCountdown(0)
      return
    }

    const updateCountdown = () => {
      const remainingMs = new Date(pendingOffer.expiresAt).getTime() - Date.now()
      const secs = Math.max(0, Math.floor(remainingMs / 1000))
      setCountdown(secs)
      if (secs === 0) {
        fetchDriverState()
      }
    }

    updateCountdown()
    const timer = window.setInterval(updateCountdown, 1000)
    return () => window.clearInterval(timer)
  }, [pendingOffer])

  // Join case room when activeCase exists
  useEffect(() => {
    if (activeCase?.id) {
      const code = activeCase.caseCode || activeCase.id
      joinCaseRoom(activeCase.id)
      if (code !== activeCase.id) {
        joinCaseRoom(code)
      }
      return () => {
        leaveCaseRoom(activeCase.id)
        if (code !== activeCase.id) {
          leaveCaseRoom(code)
        }
      }
    }
  }, [activeCase?.id, activeCase?.caseCode])

  // Fetch route line when activeCase or pendingOffer changes
  useEffect(() => {
    const fetchRoute = async () => {
      if (!ambulance || !Number.isFinite(ambulance.lat) || !Number.isFinite(ambulance.lng)) return

      let from = { lat: ambulance.lat as number, lng: ambulance.lng as number }
      let to: { lat: number; lng: number } | null = null

      if (activeCase) {
        if (activeCase.status === 'assigned' || activeCase.status === 'en_route') {
          // Route A: Route to patient scene
          to = activeCase.pickup
        } else if (activeCase.status === 'reached_patient') {
          // On scene at patient — Route A completed, no active navigation route
          to = null
        } else if (activeCase.status === 'heading_to_hospital' && activeCase.hospital) {
          // Route B: From patient scene / ambulance to destination hospital
          from = { lat: ambulance.lat as number, lng: ambulance.lng as number }
          to = activeCase.hospital
        } else {
          // handed_over, completed, cancelled
          to = null
        }
      } else if (pendingOffer) {
        const pickup = pendingOffer.pickup || pendingOffer.case?.pickup
        if (pickup) {
          to = pickup
        }
      }

      if (to && Number.isFinite(to.lat) && Number.isFinite(to.lng)) {
        try {
          const est = await api.getAmbulanceRoute(from, to)
          setRouteLine(est)
        } catch (e) {
          console.debug('Route calculation fallback:', e)
          setRouteLine(null)
        }
      } else {
        setRouteLine(null)
      }
    }
    fetchRoute()
  }, [ambulance?.lat, ambulance?.lng, activeCase?.status, pendingOffer?.attemptId])

  // Driver Login Handler
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setActionLoading(true)
    setErrorMessage(null)
    try {
      const res = await api.login(loginEmail, loginPassword)
      setUser(res.user)
      setSuccessMessage(`Logged in as ${res.user.name}`)
      fetchDriverState()
    } catch (err: any) {
      setErrorMessage(err.message || 'Login failed')
    } finally {
      setActionLoading(false)
    }
  }

  // Demo Account Selector
  const handleSelectDemoDriver = (email: string) => {
    setLoginEmail(email)
    setLoginPassword('')
    setSuccessMessage(`Selected ${email}. Enter driver password to sign in.`)
  }

  // Logout
  const handleLogout = () => {
    setStoredToken(null)
    setUser(null)
    setAmbulance(null)
    setPendingOffer(null)
    setActiveCase(null)
  }

  // Manual GPS Heartbeat
  const handleSendHeartbeat = async () => {
    setActionLoading(true)
    try {
      const res = await api.sendDriverHeartbeat()
      setLastHeartbeat(new Date().toLocaleTimeString())
      setSuccessMessage(`GPS location refreshed for ${res.label || 'ambulance'}!`)
      fetchDriverState()
    } catch (err: any) {
      setErrorMessage(err.message || 'Heartbeat failed')
    } finally {
      setActionLoading(false)
    }
  }

  // Toggle availability (Online / Offline)
  const handleToggleAvailability = async () => {
    if (!ambulance) return
    setActionLoading(true)
    try {
      const newStatus = ambulance.status === 'available' ? 'offline' : 'available'
      await api.updateAmbulanceAvailability(ambulance.id, newStatus)
      setAmbulance((prev: DriverAmbulanceInfo | null) => (prev ? { ...prev, status: newStatus } : null))
      setSuccessMessage(`Ambulance is now ${newStatus.toUpperCase()}`)
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not update status')
    } finally {
      setActionLoading(false)
    }
  }

  // Accept Dispatch Offer
  const handleAcceptOffer = async () => {
    if (!pendingOffer) return
    setActionLoading(true)
    setErrorMessage(null)
    try {
      const acceptedCase = await api.acceptDispatch(pendingOffer.attemptId)
      setActiveCase(acceptedCase)
      setPendingOffer(null)
      setSuccessMessage(`Dispatch accepted! Case ${acceptedCase.caseCode || acceptedCase.id} assigned.`)
      fetchDriverState()
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not accept offer (may have expired).')
      fetchDriverState()
    } finally {
      setActionLoading(false)
    }
  }

  // Reject Dispatch Offer
  const handleRejectOffer = async () => {
    if (!pendingOffer) return
    setActionLoading(true)
    setErrorMessage(null)
    try {
      await api.rejectDispatch(pendingOffer.attemptId, rejectReason)
      setPendingOffer(null)
      setShowRejectModal(false)
      setSuccessMessage('Offer declined. Dispatcher will reroute to next unit.')
      fetchDriverState()
    } catch (err: any) {
      setErrorMessage(err.message || 'Reject failed')
    } finally {
      setActionLoading(false)
    }
  }

  // Advance Journey Status
  const handleAdvanceStatus = async (targetStatus: CaseStatus) => {
    if (!activeCase) return
    setActionLoading(true)
    setErrorMessage(null)
    try {
      const res = await api.updateDriverJourney(activeCase.id, targetStatus)
      const updated = res.case || (res as any)
      setActiveCase(updated)
      setStatusNote('')
      setSuccessMessage(`Milestone updated: ${targetStatus.replace(/_/g, ' ').toUpperCase()}`)
      fetchDriverState()
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to update status milestone')
    } finally {
      setActionLoading(false)
    }
  }

  // Toggle Member 3 Alternative Hospital Analysis
  const handleToggleAlternatives = async () => {
    if (showAlts) {
      setShowAlts(false)
      return
    }
    if (!activeCase?.pickup) return
    setLoadingAlts(true)
    try {
      const res = await api.getHospitalRecommendations({
        lat: activeCase.pickup.lat,
        lng: activeCase.pickup.lng,
        type: activeCase.type,
        severity: activeCase.severity,
      })
      if (res && res.alternatives) {
        setAltHospitals(res.alternatives)
      }
      setShowAlts(true)
    } catch (err) {
      console.debug('Failed to load alternative hospitals:', err)
    } finally {
      setLoadingAlts(false)
    }
  }

  // Map points calculation
  const mapPoints = useMemo<[number, number][]>(() => {
    const pts: [number, number][] = []
    if (ambulance && Number.isFinite(ambulance.lat) && Number.isFinite(ambulance.lng)) {
      pts.push([ambulance.lat as number, ambulance.lng as number])
    }
    if (activeCase?.pickup && Number.isFinite(activeCase.pickup.lat) && Number.isFinite(activeCase.pickup.lng)) {
      pts.push([activeCase.pickup.lat, activeCase.pickup.lng])
    }
    if (activeCase?.hospital && Number.isFinite(activeCase.hospital.lat) && Number.isFinite(activeCase.hospital.lng)) {
      pts.push([activeCase.hospital.lat, activeCase.hospital.lng])
    }
    if (pendingOffer) {
      const p = pendingOffer.pickup || pendingOffer.case?.pickup
      if (p && Number.isFinite(p.lat) && Number.isFinite(p.lng)) {
        pts.push([p.lat, p.lng])
      }
    }
    return pts
  }, [ambulance, activeCase, pendingOffer])

  // Milestone progression configuration
  const milestoneConfig = useMemo(() => {
    if (!activeCase) return null
    const status = activeCase.status

    switch (status) {
      case 'assigned':
        return {
          step: 1,
          nextStatus: 'en_route' as CaseStatus,
          btnLabel: '🚑 Start Journey (En Route to Patient)',
          prompt: 'You have accepted the dispatch. Begin driving to the patient location now.',
          btnColor: 'btn-primary',
        }
      case 'en_route':
        return {
          step: 2,
          nextStatus: 'reached_patient' as CaseStatus,
          btnLabel: '📍 Arrived on Scene (Reached Patient)',
          prompt: 'You are on the way to the pickup address. Click when you arrive at the patient.',
          btnColor: 'btn-warning',
        }
      case 'reached_patient':
        return {
          step: 3,
          nextStatus: 'heading_to_hospital' as CaseStatus,
          btnLabel: '🏥 Depart Scene (Heading to Hospital)',
          prompt: 'Assess patient, stabilize vitals, and load into the ambulance. Click when departing for the hospital.',
          btnColor: 'btn-primary',
        }
      case 'heading_to_hospital':
        return {
          step: 4,
          nextStatus: 'handed_over' as CaseStatus,
          btnLabel: '✅ Complete Handover to Hospital ER',
          prompt: 'Transporting patient to the recommended receiving hospital. Click when arrived and care is transferred to ER doctors.',
          btnColor: 'btn-success',
        }
      case 'handed_over':
        return {
          step: 5,
          nextStatus: 'completed' as CaseStatus,
          btnLabel: '✅ Confirm Handover & Complete Mission',
          prompt: 'Patient transfer complete. Click to close this case, release your unit back to available, and return to standby.',
          btnColor: 'btn-success',
        }
      default:
        return {
          step: 0,
          nextStatus: null,
          btnLabel: `Current Status: ${status}`,
          prompt: 'Case active.',
          btnColor: 'btn-primary',
        }
    }
  }, [activeCase?.status])

  if (authChecking) {
    return (
      <div className="driver-app">
        <div className="driver-main" style={{ justifyContent: 'center', alignItems: 'center' }}>
          <div className="standby-icon">🚑</div>
          <p>Connecting to AidFlow Driver Portal…</p>
        </div>
      </div>
    )
  }

  // If not logged in, show Login Form
  if (!user) {
    return (
      <div className="driver-app">
        <header className="driver-header">
          <Link to="/" className="driver-brand">
            <Logo />
            <div className="driver-brand-text">
              <strong>AidFlow</strong>
              <small>Driver Crew Portal</small>
            </div>
          </Link>
          <Link to="/control-room" className="driver-btn">
            Control Room
          </Link>
        </header>

        <main className="driver-main">
          <div className="driver-login-box">
            <h2>Driver Portal Sign In</h2>
            <p>Sign in with your ambulance crew account or pick a demo driver below.</p>

            {errorMessage && <div className="driver-toast error">{errorMessage}</div>}

            <form onSubmit={handleLogin}>
              <div className="login-form-group">
                <label>Driver Email</label>
                <input
                  type="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="driver1@aidflow.demo"
                  required
                />
              </div>
              <div className="login-form-group">
                <label>Password</label>
                <input
                  type="password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                />
              </div>
              <button
                type="submit"
                className="driver-btn btn-primary"
                style={{ width: '100%', justifyContent: 'center', padding: '12px' }}
                disabled={actionLoading}
              >
                {actionLoading ? 'Signing in…' : 'Sign In as Driver'}
              </button>
            </form>

            <div className="demo-login-options">
              <span>Quick 1-Click Demo Driver Login:</span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                {DEMO_DRIVERS.slice(0, 6).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className="driver-chip"
                    onClick={() => handleSelectDemoDriver(d.email)}
                  >
                    🚑 {d.label.split(' ')[0]} ({d.plate})
                  </button>
                ))}
              </div>
            </div>
          </div>
        </main>
      </div>
    )
  }

  return (
    <div className="driver-app">
      {/* Top Header */}
      <header className="driver-header">
        <Link to="/" className="driver-brand">
          <Logo />
          <div className="driver-brand-text">
            <strong>AidFlow Emergency Driver</strong>
            <small>Active Crew Terminal</small>
          </div>
        </Link>

        <div className="driver-header-meta">
          <div className="amb-pill" style={{ fontSize: '11px', color: connectionStatus === 'connected' ? '#4ade80' : '#f87171' }}>
            ● {connectionStatus}
          </div>
          {ambulance ? (
            <>
              <div className="amb-pill">
                <span>🚑</span>
                <strong>{ambulance.label}</strong>
                <small style={{ color: '#94a3b8' }}>({ambulance.vehicleNumber})</small>
              </div>

              <span className={`driver-status-badge ${ambulance.status}`}>
                <span className="status-dot" />
                {ambulance.status}
              </span>

              <button
                type="button"
                className="driver-btn"
                onClick={handleToggleAvailability}
                disabled={actionLoading || activeCase != null}
                title={activeCase ? 'Cannot go offline during an active assignment' : 'Toggle availability'}
              >
                {ambulance.status === 'available' ? 'Go Offline' : 'Go Online'}
              </button>

              <button
                type="button"
                className="driver-btn"
                onClick={handleSendHeartbeat}
                disabled={actionLoading}
                title="Send current GPS coordinates to Control Room"
              >
                📡 Ping GPS {lastHeartbeat ? `(${lastHeartbeat})` : ''}
              </button>
            </>
          ) : (
            <span style={{ fontSize: '12px', color: '#94a3b8' }}>No vehicle linked</span>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', color: '#cbd5e1' }}>
              👤 <strong>{user.name}</strong>
            </span>
            <button type="button" className="driver-btn btn-danger" onClick={handleLogout}>
              Logout
            </button>
          </div>
        </div>
      </header>

      {/* Demo 1-Click Driver Switcher */}
      <div className="driver-switcher-bar">
        <span className="switcher-label">Demo Driver Switch:</span>
        <div className="driver-chips">
          {DEMO_DRIVERS.map((d) => (
            <button
              key={d.id}
              type="button"
              className={`driver-chip ${user.email === d.email ? 'active' : ''}`}
              onClick={() => handleSelectDemoDriver(d.email)}
            >
              Unit {d.id} ({d.plate})
            </button>
          ))}
        </div>
      </div>

      {/* Main Container */}
      <main className="driver-main">
        {/* Feedback Messages */}
        {errorMessage && (
          <div className="driver-toast error">
            <span>⚠️ {errorMessage}</span>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              style={{ background: 'none', border: 0, color: 'inherit', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
        )}

        {successMessage && (
          <div className="driver-toast success">
            <span>✓ {successMessage}</span>
            <button
              type="button"
              onClick={() => setSuccessMessage(null)}
              style={{ background: 'none', border: 0, color: 'inherit', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
        )}

        {/* 1. PENDING DISPATCH OFFER CARD (High Priority) */}
        {pendingOffer && (
          <section className="pending-offer-card" aria-label="Incoming Emergency Offer">
            <div className="offer-header">
              <div className="offer-title-group">
                <span className="offer-icon-pulse">🚨</span>
                <div>
                  <h2>INCOMING EMERGENCY DISPATCH OFFER</h2>
                  <p>A new emergency in your patrol sector requires immediate response.</p>
                </div>
              </div>

              <div className="offer-timer-box">
                <small>Auto-Expiry Countdown</small>
                <div className={`offer-timer-val ${countdown < 15 ? 'urgent' : ''}`}>
                  {countdown}s
                </div>
              </div>
            </div>

            <div className="offer-details-grid">
              <div className="offer-detail-box">
                <span>Incident Type &amp; Severity</span>
                <strong>
                  {pendingOffer.emergencyType || pendingOffer.case?.type || 'Medical Emergency'}
                </strong>
                <p>Severity: <b>{pendingOffer.severity || pendingOffer.case?.severity || 'HIGH'}</b></p>
              </div>

              <div className="offer-detail-box">
                <span>Pickup Location</span>
                <strong>
                  {(pendingOffer.pickup as any)?.address ||
                    pendingOffer.case?.pickup?.address ||
                    'Reported location'}
                </strong>
                <p>
                  Coordinates: {(pendingOffer.pickup?.lat || pendingOffer.case?.pickup?.lat || 0).toFixed(4)},{' '}
                  {(pendingOffer.pickup?.lng || pendingOffer.case?.pickup?.lng || 0).toFixed(4)}
                </p>
              </div>

              <div className="offer-detail-box">
                <span>Estimated Response Time</span>
                <strong>
                  ~{pendingOffer.etaMinutes || routeLine?.durationMin || 4} Minutes
                </strong>
                <p>Distance: ~{routeLine ? routeLine.distanceKm.toFixed(1) : '2.5'} km</p>
              </div>

              {pendingOffer.case?.hospital && (
                <div className="offer-detail-box">
                  <span>Destination Care Facility</span>
                  <strong>{pendingOffer.case.hospital.name}</strong>
                  <p>{pendingOffer.case.hospitalReason || 'Recommended nearest facility'}</p>
                </div>
              )}
            </div>

            <div className="offer-actions-bar">
              <button
                type="button"
                className="driver-btn btn-danger"
                onClick={() => setShowRejectModal(true)}
                disabled={actionLoading}
              >
                Decline / Reject
              </button>

              <button
                type="button"
                className="driver-btn btn-success"
                onClick={handleAcceptOffer}
                disabled={actionLoading || countdown === 0}
              >
                {actionLoading ? 'Accepting…' : '✓ ACCEPT EMERGENCY DISPATCH'}
              </button>
            </div>
          </section>
        )}

        {/* 2. ACTIVE ASSIGNMENT MISSION CONTROL */}
        {activeCase ? (
          <section className="active-case-card">
            {/* Mission Header */}
            <div className="active-case-header">
              <div className="case-badge-group">
                <span className="case-id-badge">CASE: {activeCase.caseCode || activeCase.id}</span>
                <span className="case-type-badge">
                  {EMERGENCY_TYPES.find((t) => t.id === activeCase.type)?.label || activeCase.type}
                </span>
                <span className={`severity-pill ${activeCase.severity}`}>
                  {activeCase.severity}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '13px', color: '#94a3b8' }}>
                  Reported: {new Date(activeCase.createdAt).toLocaleTimeString()}
                </span>
                <Link
                  to={`/track/${activeCase.caseCode || activeCase.id}`}
                  target="_blank"
                  className="driver-btn"
                  style={{ textDecoration: 'none' }}
                >
                  🔗 Public Tracker
                </Link>
              </div>
            </div>

            {/* 5-Step Milestone Progress Bar */}
            <div className="journey-stepper">
              {[
                { status: 'assigned', label: '1. Assigned', icon: '📋' },
                { status: 'en_route', label: '2. En Route', icon: '🚑' },
                { status: 'reached_patient', label: '3. On Scene', icon: '📍' },
                { status: 'heading_to_hospital', label: '4. Transporting', icon: '🏥' },
                { status: 'handed_over', label: '5. Handed Over', icon: '✅' },
              ].map((step, idx) => {
                const stepOrder = ['assigned', 'en_route', 'reached_patient', 'heading_to_hospital', 'handed_over']
                const currentIdx = stepOrder.indexOf(activeCase.status)
                const isCompleted = currentIdx > idx
                const isCurrent = currentIdx === idx

                return (
                  <div
                    key={step.status}
                    className={`stepper-item ${isCompleted ? 'completed' : ''} ${isCurrent ? 'current' : ''}`}
                  >
                    <div className="step-circle">
                      {isCompleted ? '✓' : step.icon}
                    </div>
                    <span className="step-label">{step.label}</span>
                  </div>
                )
              })}
            </div>

            {/* Active Mission Body (2 Columns) */}
            <div className="active-mission-grid">
              {/* Left Column: Dossier & Controls */}
              <div className="mission-left">
                {/* Milestone Progression Action Box */}
                {milestoneConfig && (
                  <div className="milestone-control-box">
                    <div className="milestone-prompt">
                      <strong>Current Mission Milestone: {activeCase.status.replace(/_/g, ' ').toUpperCase()}</strong>
                      <span>{milestoneConfig.prompt}</span>
                    </div>

                    {milestoneConfig.nextStatus && (
                      <>
                        <input
                          type="text"
                          className="milestone-note-input"
                          placeholder="Optional crew note (e.g. 'Patient conscious, IV administered, oxygen normal')"
                          value={statusNote}
                          onChange={(e) => setStatusNote(e.target.value)}
                        />

                        <button
                          type="button"
                          className={`milestone-cta-btn ${milestoneConfig.btnColor}`}
                          onClick={() => handleAdvanceStatus(milestoneConfig.nextStatus!)}
                          disabled={actionLoading}
                        >
                          {actionLoading ? 'Updating milestone…' : milestoneConfig.btnLabel}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {/* Patient Dossier */}
                <div className="dossier-card">
                  <h3>👤 Patient &amp; Caller Details</h3>
                  <div className="dossier-info-row">
                    <span>Caller Name</span>
                    <strong>{activeCase.reporterName}</strong>
                  </div>
                  <div className="dossier-info-row">
                    <span>Emergency Contact Phone</span>
                    <a href={`tel:${activeCase.reporterPhone}`} className="phone-link">
                      📞 {activeCase.reporterPhone}
                    </a>
                  </div>
                  {activeCase.description && (
                    <div className="dossier-info-row">
                      <span>Medical Symptoms / Notes</span>
                      <strong>{activeCase.description}</strong>
                    </div>
                  )}
                  <div className="dossier-info-row">
                    <span>Pickup Address</span>
                    <strong>📍 {activeCase.pickup.address || 'Address provided on map'}</strong>
                  </div>
                </div>

                {/* Receiving Hospital Dossier */}
                {activeCase.hospital && (
                  <div className="dossier-card">
                    <h3>🏥 Destination Care Facility</h3>
                    <div className="dossier-info-row">
                      <span>Hospital Name</span>
                      <strong>{activeCase.hospital.name}</strong>
                    </div>
                    <div className="dossier-info-row">
                      <span>Hospital Address</span>
                      <strong>📍 {activeCase.hospital.address || 'Bengaluru'}</strong>
                    </div>
                    {activeCase.hospital.phone && (
                      <div className="dossier-info-row">
                        <span>Emergency Desk Phone</span>
                        <a href={`tel:${activeCase.hospital.phone}`} className="phone-link">
                          📞 {activeCase.hospital.phone}
                        </a>
                      </div>
                    )}
                    <div className="dossier-info-row">
                      <span>Available Bed Capacity</span>
                      <strong>
                        {activeCase.hospital.beds ?? 'Unknown'} General Beds ·{' '}
                        {activeCase.hospital.icuBeds ?? 'Unknown'} ICU Beds
                      </strong>
                    </div>
                    {activeCase.hospitalReason && (
                      <div className="dossier-info-row">
                        <span>Recommendation Algorithm Reason</span>
                        <p style={{ margin: '4px 0 0', color: '#93c5fd', fontSize: '12px' }}>
                          {activeCase.hospitalReason}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right Column: Live Map & Activity Timeline */}
              <div className="mission-right">
                {/* Member 3 Live Road Navigation HUD */}
                <div className="driver-nav-hud">
                  <div className="nav-hud-top">
                    <div className="nav-phase-badge">
                      {activeCase.status === 'heading_to_hospital' ? (
                        <>
                          <span className="phase-indicator phase-hospital">🏥 ROUTE B</span>
                          <strong>TRANSPORTING TO RECEIVING HOSPITAL</strong>
                        </>
                      ) : activeCase.status === 'handed_over' ? (
                        <>
                          <span className="phase-indicator phase-hospital">🏥 HANDOVER</span>
                          <strong>ARRIVED AT HOSPITAL — CLINICAL HANDOVER IN PROGRESS</strong>
                        </>
                      ) : activeCase.status === 'reached_patient' ? (
                        <>
                          <span className="phase-indicator phase-patient">📍 ON SCENE</span>
                          <strong>ARRIVED AT SCENE — STABILIZING PATIENT</strong>
                        </>
                      ) : (
                        <>
                          <span className="phase-indicator phase-patient">🚑 ROUTE A</span>
                          <strong>EN ROUTE TO PATIENT SCENE</strong>
                        </>
                      )}
                    </div>

                    <div className="nav-stats-group">
                      <div className="nav-stat-item">
                        <span className="nav-stat-label">ROAD DISTANCE</span>
                        <strong className="nav-stat-val">
                          {activeCase.status === 'reached_patient'
                            ? '0.00 km (At Scene)'
                            : activeCase.status === 'handed_over'
                            ? '0.00 km (At Hospital)'
                            : routeLine
                            ? `${routeLine.distanceKm.toFixed(2)} km`
                            : activeCase.routeDistanceKm
                            ? `${activeCase.routeDistanceKm.toFixed(2)} km`
                            : 'Calculating…'}
                        </strong>
                      </div>
                      <div className="nav-stat-item">
                        <span className="nav-stat-label">TRANSIT ETA</span>
                        <strong className="nav-stat-val highlight">
                          {activeCase.status === 'reached_patient'
                            ? 'On Scene'
                            : activeCase.status === 'handed_over'
                            ? 'Handover'
                            : routeLine
                            ? `~${routeLine.durationMin.toFixed(1)} min`
                            : activeCase.etaMinutes
                            ? `~${activeCase.etaMinutes} min`
                            : 'Calculating…'}
                        </strong>
                      </div>
                      <div className="nav-stat-item">
                        <span className="nav-stat-label">ROUTING ENGINE</span>
                        <span className="nav-stat-engine">
                          {routeLine?.source === 'haversine_fallback' || activeCase.etaSource === 'haversine_fallback' ? (
                            <span style={{ color: '#f59e0b', fontWeight: 600 }}>⚠️ Haversine Fallback (Straight Line)</span>
                          ) : routeLine?.source === 'python' || routeLine?.source === 'python_astar' || activeCase.etaSource === 'python' ? (
                            '⚡ Python A* (OSM Road Graph · 72k Nodes)'
                          ) : (
                            '⚡ A* Road Routing Engine (30 km/h)'
                          )}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="nav-destination-row">
                    <span className="nav-dest-prefix">
                      {['heading_to_hospital', 'handed_over'].includes(activeCase.status) ? 'DESTINATION HOSPITAL:' : 'PICKUP LOCATION:'}
                    </span>
                    <strong className="nav-dest-name">
                      {['heading_to_hospital', 'handed_over'].includes(activeCase.status)
                        ? activeCase.hospital ? `${activeCase.hospital.name} (${activeCase.hospital.address || 'Bengaluru'})` : 'Hospital Allocated'
                        : activeCase.pickup.address || `Lat ${activeCase.pickup.lat.toFixed(4)}, Lng ${activeCase.pickup.lng.toFixed(4)}`}
                    </strong>
                  </div>

                  {activeCase.hospitalReason && (
                    <div className="nav-rationale-row">
                      <span className="nav-rationale-tag">MEMBER 3 RECOMMENDATION RATIONALE</span>
                      <p>{activeCase.hospitalReason}</p>
                    </div>
                  )}

                  <div className="nav-alts-bar">
                    <button
                      type="button"
                      className="nav-alts-toggle-btn"
                      onClick={handleToggleAlternatives}
                      disabled={loadingAlts}
                    >
                      {loadingAlts ? 'Loading alternatives…' : showAlts ? '▲ Hide Evaluated Alternatives' : '▼ Inspect Evaluated Alternative Hospitals (Member 3 Engine)'}
                    </button>
                  </div>

                  {showAlts && (
                    <div className="nav-alternatives-drawer">
                      <h4>Hospital Recommendation Ranking &amp; Evaluated Options:</h4>
                      <p className="alts-disclaimer">
                        Evaluated using Member 3 hospital ranking rules (CONTRACT.md §8): specialty matching, capacity penalties, 60-min staleness check, and A* road-network transit time.
                      </p>
                      <div className="alts-grid">
                        {altHospitals.length > 0 ? (
                          altHospitals.map((alt, idx) => (
                            <div key={idx} className="alt-hospital-card">
                              <div className="alt-card-header">
                                <strong>Option #{idx + 2}: {alt.hospital?.name || alt.name}</strong>
                                <span className="alt-eta-badge">~{alt.etaMinutes || alt.eta_min || 8} min</span>
                              </div>
                              <p className="alt-reason">{alt.factors ? alt.factors.join(', ') : alt.reason || 'Candidate facility evaluated'}</p>
                              <div className="alt-meta">
                                <span>Distance: {(alt.distanceKm || alt.distance_km || 3).toFixed(1)} km</span>
                                <span>Beds: {alt.hospital?.beds ?? 'N/A'} (ICU: {alt.hospital?.icu_beds ?? 'N/A'})</span>
                              </div>
                            </div>
                          ))
                        ) : (
                          <div className="alt-hospital-card">
                            <p>Loading candidate evaluation details...</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Interactive Map */}
                <div className="driver-map-panel">
                  <MapContainer
                    center={[ambulance?.lat || 12.9716, ambulance?.lng || 77.5946]}
                    zoom={13}
                    scrollWheelZoom={true}
                  >
                    <TileLayer
                      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    />

                    <MapBoundsController points={mapPoints} />

                    {/* Ambulance Marker */}
                    {ambulance && Number.isFinite(ambulance.lat) && Number.isFinite(ambulance.lng) && (
                      <Marker position={[ambulance.lat as number, ambulance.lng as number]} icon={ambulanceMarkerIcon}>
                        <Popup>
                          <strong>{ambulance.label}</strong>
                          <br />
                          Plate: {ambulance.vehicleNumber}
                          <br />
                          Status: {ambulance.status}
                        </Popup>
                      </Marker>
                    )}

                    {/* Patient Marker */}
                    {activeCase.pickup && (
                      <Marker
                        position={[activeCase.pickup.lat, activeCase.pickup.lng]}
                        icon={patientMarkerIcon}
                      >
                        <Popup>
                          <strong>Patient Pickup Location</strong>
                          <br />
                          {activeCase.pickup.address}
                          <br />
                          Caller: {activeCase.reporterName} ({activeCase.reporterPhone})
                        </Popup>
                      </Marker>
                    )}

                    {/* Hospital Marker */}
                    {activeCase.hospital && (
                      <Marker
                        position={[activeCase.hospital.lat, activeCase.hospital.lng]}
                        icon={hospitalMarkerIcon}
                      >
                        <Popup>
                          <strong>{activeCase.hospital.name}</strong>
                          <br />
                          {activeCase.hospital.address}
                          <br />
                          Beds: {activeCase.hospital.beds ?? 'N/A'}, ICU: {activeCase.hospital.icuBeds ?? 'N/A'}
                        </Popup>
                      </Marker>
                    )}

                    {/* Route Polyline */}
                    {routeLine && routeLine.geometry && (
                      <Polyline
                        positions={routeLine.geometry.map((p) => [p.lat, p.lng])}
                        pathOptions={{ color: '#0284c7', weight: 5, opacity: 0.8 }}
                      />
                    )}
                  </MapContainer>
                </div>

                {/* Status Audit History */}
                <div className="dossier-card">
                  <h3>📜 Status Progression Log</h3>
                  <div className="case-history-list">
                    {activeCase.history && activeCase.history.length > 0 ? (
                      activeCase.history.map((h, i) => (
                        <div key={i} className="history-entry">
                          <span className="history-bullet" />
                          <div className="history-text">
                            <strong>{h.status.replace(/_/g, ' ').toUpperCase()}</strong>
                            <small>{new Date(h.at).toLocaleTimeString()}</small>
                            {h.note && <p>{h.note}</p>}
                          </div>
                        </div>
                      ))
                    ) : (
                      <p style={{ color: '#94a3b8', fontSize: '12px' }}>
                        Initial status: {activeCase.status}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </section>
        ) : !pendingOffer ? (
          /* 3. STANDBY STATE (No active emergency, waiting for calls) */
          <div className="standby-state">
            <div className="standby-icon">🚑</div>
            <h2>Ambulance Crew on Standby</h2>
            <p>
              Your unit <b>{ambulance?.label || 'Ambulance'}</b> is currently{' '}
              <span className={`driver-status-badge ${ambulance?.status || 'available'}`}>
                {ambulance?.status || 'available'}
              </span>{' '}
              and ready for automatic dispatch in the Bengaluru area.
            </p>
            <p style={{ fontSize: '12px', color: '#64748b' }}>
              Keep this screen active. When a citizen reports an emergency or the Control Room assigns a case,
              an urgent offer will appear here with an audible alert.
            </p>

            {ambulance && (
              <div style={{ marginTop: '16px', display: 'flex', gap: '12px' }}>
                <button
                  type="button"
                  className="driver-btn btn-primary"
                  onClick={handleSendHeartbeat}
                  disabled={actionLoading}
                >
                  📡 Send GPS Heartbeat Now
                </button>
                <Link to="/emergency" className="driver-btn" target="_blank" style={{ textDecoration: 'none' }}>
                  🚨 Simulate Incoming Report
                </Link>
                <Link to="/control-room" className="driver-btn" target="_blank" style={{ textDecoration: 'none' }}>
                  ▦ Open Control Room
                </Link>
              </div>
            )}
          </div>
        ) : null}
      </main>

      {/* Reject Modal */}
      {showRejectModal && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '16px',
          }}
        >
          <div
            style={{
              background: '#0d1728',
              border: '1px solid #1c2e47',
              borderRadius: '12px',
              padding: '24px',
              maxWidth: '440px',
              width: '100%',
            }}
          >
            <h3 style={{ margin: '0 0 10px', color: '#f87171' }}>Decline Emergency Offer?</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 16px' }}>
              Please provide a reason so the system can promptly reroute this emergency to the next closest ambulance.
            </p>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 700, display: 'block', marginBottom: '6px' }}>
                REASON FOR DECLINING
              </label>
              <select
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px',
                  background: '#091322',
                  border: '1px solid #1c2e47',
                  borderRadius: '6px',
                  color: '#fff',
                  fontSize: '13px',
                }}
              >
                <option value="Traffic delay / unreachable">Heavy traffic / route blockage</option>
                <option value="Vehicle mechanical issue">Vehicle mechanical / technical issue</option>
                <option value="Paramedic equipment restock">Restocking vital medical supplies</option>
                <option value="Crew shift change">Crew shift change / fatigue</option>
                <option value="Other">Other emergency operational constraint</option>
              </select>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                className="driver-btn"
                onClick={() => setShowRejectModal(false)}
                disabled={actionLoading}
              >
                Cancel
              </button>
              <button
                type="button"
                className="driver-btn btn-danger"
                onClick={handleRejectOffer}
                disabled={actionLoading}
              >
                {actionLoading ? 'Declining…' : 'Confirm Decline'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
