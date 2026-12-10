import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { MapContainer, Marker, Polyline, Popup, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './hospital-routing.css'
import { ControlShell } from './ControlRoom'
import { api, type HospitalNeed, type HospitalRecommendationResult, type RecommendedHospitalOption } from '../api/client'
import { defaultNeedsForCase } from '../components/HospitalRecommendationPanel'
import { createAmbulanceDivIcon, createHospitalDivIcon } from '../components/map/svgMarkers'
import { onSocketEvent } from '../realtime/socket'
import type { EmergencyCase, Hospital, LatLng } from '../types/contract'

const CAPABILITY_OPTIONS: Array<{ id: HospitalNeed; label: string }> = [
  { id: 'ICU', label: 'Intensive care (ICU)' },
  { id: 'TRAUMA', label: 'Trauma surgery' },
  { id: 'CARDIAC', label: 'Cardiac / cath lab' },
  { id: 'NEURO', label: 'Neuro / stroke' },
  { id: 'MATERNITY', label: 'Maternity' },
  { id: 'PAEDIATRIC', label: 'Paediatric' },
  { id: 'GENERAL', label: 'General medicine' },
]

const BENGALURU_DEFAULT: LatLng = { lat: 12.9716, lng: 77.5946 }

const PICKUP_PRESETS: Array<{ name: string; lat: number; lng: number }> = [
  { name: 'Indiranagar 100 Feet Rd', lat: 12.9716, lng: 77.6412 },
  { name: 'Defence Colony Metro', lat: 12.9782, lng: 77.6441 },
  { name: 'CMH Road Corner', lat: 12.9789, lng: 77.6384 },
  { name: 'Koramangala 80 Ft Rd', lat: 12.9352, lng: 77.6245 },
]

const pickupPinIcon = L.divIcon({
  className: '',
  html: '<div class="hr-marker-pickup" title="Emergency Pickup"></div>',
  iconSize: [24, 24],
  iconAnchor: [12, 12],
})

const hospitalBgIcon = createHospitalDivIcon({ variant: 'directory' })

const hospitalDestIcon = createHospitalDivIcon({ variant: 'recommended' })

const ambulanceMovingIcon = createAmbulanceDivIcon({ variant: 'active' })

function haversineMeters(a: [number, number], b: [number, number]): number {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b[0] - a[0])
  const dLng = toRad(b[1] - a[1])
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x))
}

function buildCumulativeDistances(pts: [number, number][]): { cum: number[]; total: number } {
  const cum = [0]
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + haversineMeters(pts[i - 1], pts[i]))
  }
  return { cum, total: cum[cum.length - 1] || 0 }
}

function interpolateAlongRoad(
  pts: [number, number][],
  cum: number[],
  total: number,
  frac: number,
): { idx: number; pos: [number, number] } | null {
  if (pts.length === 0) return null
  if (pts.length === 1 || frac <= 0 || total <= 0) return { idx: 0, pos: pts[0] }
  if (frac >= 1) return { idx: pts.length - 1, pos: pts[pts.length - 1] }

  const d = frac * total
  let lo = 0
  let hi = cum.length - 1
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= d) lo = mid
    else hi = mid
  }
  const seg = cum[hi] - cum[lo]
  const f = seg > 0 ? (d - cum[lo]) / seg : 0
  const a = pts[lo]
  const b = pts[hi]
  return {
    idx: lo,
    pos: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f],
  }
}

function MapController({
  polyline,
  center,
  fitNonce,
  recentreNonce,
  useCenterNonce,
  isFullscreen,
  reduceMotion,
  onPickPoint,
  onUseMapCenter,
}: {
  polyline: [number, number][]
  center: LatLng
  fitNonce: number
  recentreNonce: number
  useCenterNonce: number
  isFullscreen: boolean
  reduceMotion: boolean
  onPickPoint: (pt: LatLng) => void
  onUseMapCenter: (pt: LatLng) => void
}) {
  const map = useMap()

  useMapEvents({
    click(e) {
      onPickPoint({ lat: e.latlng.lat, lng: e.latlng.lng })
    },
  })

  useEffect(() => {
    const id = window.setTimeout(() => {
      map.invalidateSize()
    }, 80)
    return () => window.clearTimeout(id)
  }, [map, isFullscreen])

  useEffect(() => {
    if (polyline.length >= 2) {
      map.fitBounds(L.latLngBounds(polyline), {
        padding: [48, 48],
        maxZoom: 15,
        animate: !reduceMotion,
      })
    }
  }, [map, polyline, fitNonce, reduceMotion])

  useEffect(() => {
    if (recentreNonce > 0) {
      map.setView([center.lat, center.lng], 13, { animate: !reduceMotion })
    }
  }, [map, center.lat, center.lng, recentreNonce, reduceMotion])

  useEffect(() => {
    if (useCenterNonce > 0) {
      const c = map.getCenter()
      onUseMapCenter({ lat: c.lat, lng: c.lng })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useCenterNonce])

  return null
}

export default function HospitalRouting() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const initialCaseId = searchParams.get('caseId') || ''
  const initialHospitalName = searchParams.get('hospital') || ''
  const initialLiveTracking = searchParams.get('liveTracking') === '1'

  const [activeTab, setActiveTab] = useState<'recommend' | 'hospitals' | 'overview'>('recommend')
  const [hospSearch, setHospSearch] = useState<string>('')
  const [hospSort, setHospSort] = useState<'name' | 'beds' | 'icu'>('name')

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('aidflow_hr_theme') === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })
  const [reduceMotion, setReduceMotion] = useState<boolean>(() => {
    try {
      return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    } catch {
      return false
    }
  })
  const [motionNotice, setMotionNotice] = useState<string | null>(null)
  const [showAbout, setShowAbout] = useState<boolean>(false)
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false)
  const [serviceStatus, setServiceStatus] = useState<'checking' | 'online' | 'offline'>('checking')

  const [cases, setCases] = useState<EmergencyCase[]>([])
  const [selectedCaseId, setSelectedCaseId] = useState<string>(initialCaseId || '')
  const [pickup, setPickup] = useState<LatLng>(BENGALURU_DEFAULT)
  const [latInput, setLatInput] = useState<string>(BENGALURU_DEFAULT.lat.toFixed(6))
  const [lngInput, setLngInput] = useState<string>(BENGALURU_DEFAULT.lng.toFixed(6))
  const [pickupLabel, setPickupLabel] = useState<string>('Bengaluru')
  const [coordError, setCoordError] = useState<string | null>(null)
  const [useCenterNonce, setUseCenterNonce] = useState<number>(0)
  const [needs, setNeeds] = useState<HospitalNeed[]>(['ICU', 'CARDIAC'])
  const [maxAlternatives, setMaxAlternatives] = useState<number>(3)

  const [hospitals, setHospitals] = useState<Hospital[]>([])
  const [showHospitals, setShowHospitals] = useState<boolean>(true)
  const [fitNonce, setFitNonce] = useState<number>(0)
  const [recentreNonce, setRecentreNonce] = useState<number>(0)

  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<HospitalRecommendationResult | null>(null)
  const [selectedDestination, setSelectedDestination] = useState<RecommendedHospitalOption | null>(null)
  const [activeRoute, setActiveRoute] = useState<{
    label: string
    hospitalId: string
    lat: number
    lng: number
    distanceKm: number
    etaMin: number
    polyline: [number, number][]
  } | null>(null)
  const [roundTripMs, setRoundTripMs] = useState<number | null>(null)
  const [preAlertStatus, setPreAlertStatus] = useState<string | null>(null)

  // Smooth 60fps distance-based route preview state (0..1)
  const [progress, setProgress] = useState<number>(1)
  const [playing, setPlaying] = useState<boolean>(false)
  const [speed, setSpeed] = useState<1 | 2 | 4>(1)
  const [liveTrackingTarget, setLiveTrackingTarget] = useState<{
    caseId: string
    hospitalId: string
    hospitalName: string
  } | null>(null)
  const rafRef = useRef<number>(0)
  const lastFrameRef = useRef<number>(0)
  const completedTripRef = useRef<string | null>(null)

  const showToast = (msg: string) => {
    setMotionNotice(msg)
    window.setTimeout(() => setMotionNotice(null), 2600)
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false)
        setShowAbout(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'light' ? 'dark' : 'light'
      try {
        localStorage.setItem('aidflow_hr_theme', next)
      } catch {
        /* ignore */
      }
      return next
    })
  }

  const toggleReduceMotion = () => {
    setReduceMotion((prev) => {
      const next = !prev
      if (next) {
        setPlaying(false)
        cancelAnimationFrame(rafRef.current)
        setProgress(1)
        showToast('Reduce motion enabled — route shown without animation.')
      } else {
        showToast('Smooth route animation enabled.')
      }
      return next
    })
  }

  useEffect(() => {
    const checkHealth = async () => {
      try {
        const base = (import.meta.env.VITE_API_URL ?? 'http://localhost:4000').replace(/\/+$/, '')
        const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) })
        setServiceStatus(res.ok ? 'online' : 'offline')
      } catch {
        setServiceStatus('offline')
      }
    }
    void checkHealth()
    const timer = window.setInterval(() => void checkHealth(), 30000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    void api.listControlRoomCases().then((list) => {
      setCases(list)
      const target =
        (initialCaseId && list.find((c) => c.id === initialCaseId)) ||
        list.find((c) => c.status !== 'completed' && c.status !== 'cancelled') ||
        list[0]
      if (target) {
        const pt = { lat: target.pickup.lat, lng: target.pickup.lng }
        setSelectedCaseId(target.id)
        updatePickupState(pt, target.pickup.address || target.id)
        const initNeeds = defaultNeedsForCase(target.type, target.severity, target.description)
        setNeeds(initNeeds)
        void runRecommend(target.id, pt, target.type, target.severity, initNeeds, 3)
      } else {
        void runRecommend(undefined, BENGALURU_DEFAULT, 'cardiac', 'critical', ['ICU', 'CARDIAC'], 3)
      }
    }).catch(() => {
      void runRecommend(undefined, BENGALURU_DEFAULT, 'cardiac', 'critical', ['ICU', 'CARDIAC'], 3)
    })

    void api.listHospitals().then(setHospitals).catch(() => undefined)

    const refreshCases = () => {
      void api.listControlRoomCases().then(setCases).catch(() => undefined)
    }
    const unsubCreated = onSocketEvent('case:created', (payload) => {
      refreshCases()
      if (!initialCaseId && payload?.emergency) {
        const incoming = payload.emergency
        const nextPickup = { lat: incoming.pickup.lat, lng: incoming.pickup.lng }
        const nextNeeds = defaultNeedsForCase(incoming.type, incoming.severity, incoming.description)
        setSelectedCaseId(incoming.id)
        setPickup(nextPickup)
        setNeeds(nextNeeds)
        void runRecommend(incoming.id, nextPickup, incoming.type, incoming.severity, nextNeeds, maxAlternatives)
        showToast(`New emergency ${incoming.id} received & loaded.`)
      }
    })
    const unsubStatus = onSocketEvent('case:status', (ev) => {
      refreshCases()
      if (ev?.status === 'assigned' || ev?.status === 'heading_to_hospital' || ev?.status === 'en_route') {
        setProgress(0)
        setPlaying(true)
      }
    })
    const unsubOffered = onSocketEvent('dispatch:offered', refreshCases)
    const unsubAccepted = onSocketEvent('dispatch:accepted', (ev) => {
      refreshCases()
      if (ev?.caseId) {
        setSelectedCaseId(ev.caseId)
      }
      setProgress(0)
      setPlaying(true)
      showToast(`Ambulance assigned for ${ev?.caseId || 'case'} — tracking route to selected hospital.`)
    })
    const unsubRejected = onSocketEvent('dispatch:rejected', refreshCases)
    const unsubTimeout = onSocketEvent('dispatch:timeout', refreshCases)
    const unsubReassigned = onSocketEvent('dispatch:reassigned', refreshCases)
    const unsubHospitalIncoming = onSocketEvent('hospital:incoming', refreshCases)
    const unsubLocation = onSocketEvent('ambulance:location', (loc) => {
      setCases((prev) =>
        prev.map((c) =>
          c.ambulance?.id === loc.ambulanceId
            ? { ...c, ambulance: { ...c.ambulance, lat: loc.lat, lng: loc.lng, lastLocationAt: loc.timestamp } }
            : c,
        ),
      )
    })
    const pollTimer = window.setInterval(refreshCases, 5000)

    return () => {
      unsubCreated()
      unsubStatus()
      unsubOffered()
      unsubAccepted()
      unsubRejected()
      unsubTimeout()
      unsubReassigned()
      unsubHospitalIncoming()
      unsubLocation()
      window.clearInterval(pollTimer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const updatePickupState = (pt: LatLng, label: string) => {
    const rounded = {
      lat: Math.round(pt.lat * 1e6) / 1e6,
      lng: Math.round(pt.lng * 1e6) / 1e6,
    }
    setPickup(rounded)
    setLatInput(rounded.lat.toFixed(6))
    setLngInput(rounded.lng.toFixed(6))
    setPickupLabel(label)
    setCoordError(null)
  }

  const parseManualCoords = (): LatLng | null => {
    const lat = Number(latInput)
    const lng = Number(lngInput)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || latInput.trim() === '' || lngInput.trim() === '') {
      setCoordError('Latitude and longitude must be valid numbers.')
      return null
    }
    if (lat < -90 || lat > 90) {
      setCoordError('Latitude must be between -90 and 90.')
      return null
    }
    if (lng < -180 || lng > 180) {
      setCoordError('Longitude must be between -180 and 180.')
      return null
    }
    setCoordError(null)
    return { lat, lng }
  }

  const selectedCase = useMemo(
    () => cases.find((c) => c.id === selectedCaseId) || null,
    [cases, selectedCaseId],
  )

  const runRecommend = async (
    caseId: string | undefined,
    origin: LatLng,
    emergencyType?: string,
    severity?: 'critical' | 'high' | 'medium',
    selectedNeeds: HospitalNeed[] = needs,
    alts: number = maxAlternatives,
  ) => {
    setLoading(true)
    setError(null)
    setPreAlertStatus(null)
    setPlaying(false)
    cancelAnimationFrame(rafRef.current)
    const t0 = performance.now()
    try {
      const data = await api.recommendHospitalWithRoute({
        caseId,
        pickup: origin,
        emergencyType,
        severity,
        needs: selectedNeeds,
        maxAlternatives: alts,
      })
      setRoundTripMs(Math.round(performance.now() - t0))
      setResult(data)

      // If redirected back after Pre-Alert acknowledgement, lock onto that exact hospital & start Live Tracking
      const ackMatch =
        initialHospitalName &&
        ([data.recommended, ...data.alternatives].find(
          (h) => h.name.toLowerCase() === initialHospitalName.toLowerCase(),
        ) || null)

      if (ackMatch && ackMatch.hospitalId !== data.recommended.hospitalId) {
        const resolved = resolveAltCoords(ackMatch)
        setSelectedDestination(resolved)
        const dLat = resolved.lat ?? data.recommended.lat
        const dLng = resolved.lng ?? data.recommended.lng
        try {
          const r = await api.getAmbulanceRoute(origin, { lat: dLat, lng: dLng })
          const poly: Array<[number, number]> =
            r.geometry && r.geometry.length >= 2
              ? r.geometry.map((p) => [p.lat, p.lng])
              : [[origin.lat, origin.lng], [dLat, dLng]]
          setActiveRoute({
            label: resolved.name,
            hospitalId: resolved.hospitalId,
            lat: dLat,
            lng: dLng,
            distanceKm: r.distanceKm,
            etaMin: r.durationMin,
            polyline: poly,
          })
        } catch {
          setActiveRoute({
            label: resolved.name,
            hospitalId: resolved.hospitalId,
            lat: dLat,
            lng: dLng,
            distanceKm: resolved.distanceKm,
            etaMin: resolved.etaMin,
            polyline: [[origin.lat, origin.lng], [dLat, dLng]],
          })
        }
        if (initialLiveTracking && caseId) {
          setLiveTrackingTarget({
            caseId,
            hospitalId: resolved.hospitalId,
            hospitalName: resolved.name,
          })
          setPreAlertStatus(`Pre-alert acknowledged by ${resolved.name} · Live tracking active`)
          setProgress(0)
          setPlaying(!reduceMotion)
        } else {
          setProgress(1)
        }
      } else {
        setSelectedDestination(data.recommended)
        setActiveRoute({
          label: data.recommended.name,
          hospitalId: data.recommended.hospitalId,
          lat: data.recommended.lat,
          lng: data.recommended.lng,
          distanceKm: data.route.distanceKm,
          etaMin: data.route.etaMin,
          polyline: data.route.polyline,
        })
        if (initialLiveTracking && caseId) {
          setLiveTrackingTarget({
            caseId,
            hospitalId: data.recommended.hospitalId,
            hospitalName: data.recommended.name,
          })
          setPreAlertStatus(`Pre-alert acknowledged by ${data.recommended.name} · Live tracking active`)
          setProgress(0)
          setPlaying(!reduceMotion)
        } else {
          setProgress(1)
        }
      }
      setFitNonce((n) => n + 1)
    } catch (err: any) {
      setError(err?.message || 'Could not compute hospital recommendation.')
    } finally {
      setLoading(false)
    }
  }

  const handleSelectCase = (id: string) => {
    setSelectedCaseId(id)
    const found = cases.find((c) => c.id === id)
    if (!found) return
    const nextPickup = { lat: found.pickup.lat, lng: found.pickup.lng }
    const nextNeeds = defaultNeedsForCase(found.type, found.severity, found.description)
    updatePickupState(nextPickup, found.pickup.address || found.id)
    setNeeds(nextNeeds)
    void runRecommend(found.id, nextPickup, found.type, found.severity, nextNeeds, maxAlternatives)
  }

  const resolveAltCoords = (alt: HospitalRecommendationResult['alternatives'][number]) => {
    if (alt.lat != null && alt.lng != null) return alt
    const dirMatch = hospitals.find(
      (h) => h.id === alt.hospitalId || h.name.toLowerCase() === alt.name.toLowerCase(),
    )
    return dirMatch ? { ...alt, lat: dirMatch.lat, lng: dirMatch.lng } : alt
  }

  const handleShowAlternativeRoute = async (
    rawAlt: HospitalRecommendationResult['alternatives'][number],
    alsoSelect = false,
  ) => {
    const alt = resolveAltCoords(rawAlt)
    if (alsoSelect) {
      setSelectedDestination(alt)
      setPreAlertStatus(null)
      setLiveTrackingTarget(null)
      showToast(`Selected ${alt.name} for pre-alert`)
    }
    if (alt.lat == null || alt.lng == null) return
    try {
      const route = await api.getAmbulanceRoute(pickup, { lat: alt.lat, lng: alt.lng })
      const poly: Array<[number, number]> =
        route.geometry && route.geometry.length >= 2
          ? route.geometry.map((p) => [p.lat, p.lng])
          : [[pickup.lat, pickup.lng], [alt.lat, alt.lng]]
      setPlaying(false)
      cancelAnimationFrame(rafRef.current)
      setActiveRoute({
        label: alt.name,
        hospitalId: alt.hospitalId,
        lat: alt.lat,
        lng: alt.lng,
        distanceKm: route.distanceKm,
        etaMin: route.durationMin,
        polyline: poly,
      })
      if (alsoSelect) {
        setSelectedDestination({
          ...alt,
          distanceKm: route.distanceKm,
          etaMin: route.durationMin,
        })
      }
      setProgress(0)
      setFitNonce((n) => n + 1)
    } catch {
      // Fallback direct line if route fetch fails so selected hospital still updates on map
      setActiveRoute({
        label: alt.name,
        hospitalId: alt.hospitalId,
        lat: alt.lat,
        lng: alt.lng,
        distanceKm: alt.distanceKm,
        etaMin: alt.etaMin,
        polyline: [[pickup.lat, pickup.lng], [alt.lat, alt.lng]],
      })
      setProgress(0)
      setFitNonce((n) => n + 1)
    }
  }

  const handleSendPreAlert = async () => {
    if (!selectedCase || !result) return
    const target = selectedDestination || result.recommended
    setPreAlertStatus('Sending pre-alert...')
    try {
      await api.createHospitalPreAlert({
        caseCode: selectedCase.id,
        emergencyType: selectedCase.type,
        severity: selectedCase.severity,
        patientName: selectedCase.reporterName,
        patientPhone: selectedCase.reporterPhone,
        description: selectedCase.description,
        pickupAddress: selectedCase.pickup.address,
        pickupLat: selectedCase.pickup.lat,
        pickupLng: selectedCase.pickup.lng,
        ambulanceLabel: selectedCase.ambulance?.label || 'Assigned ambulance',
        ambulanceVehicleNumber: selectedCase.ambulance?.vehicleNumber,
        ambulanceId: selectedCase.ambulance?.id,
        hospitalName: target.name,
        etaMinutes: Math.round(target.etaMin),
      })
      setPreAlertStatus(`Pre-alert sent to ${target.name} — redirecting to Pre-alert for acknowledgement…`)
      showToast(`Pre-alert sent to ${target.name}. Please acknowledge on the Pre-alert page.`)
      void api.listControlRoomCases().then(setCases).catch(() => undefined)
      window.setTimeout(() => {
        navigate('/pre-alerts')
      }, 600)
    } catch (err: any) {
      setPreAlertStatus(err?.message || 'Failed to send pre-alert')
    }
  }

  const activePolyline = activeRoute?.polyline || []
  const { cum, total } = useMemo(() => buildCumulativeDistances(activePolyline), [activePolyline])
  const previewDurationMs = useMemo(
    () => Math.min(24000, Math.max(12000, (total / 1000) * 3500)),
    [total],
  )

  // Auto-start ambulance route animation to the selected hospital whenever the active case is accepted/en route
  const autoPlayedCaseRef = useRef<string | null>(null)
  useEffect(() => {
    if (!selectedCase || reduceMotion || activePolyline.length < 2) return
    const isMovingCase = ['assigned', 'en_route', 'reached_patient', 'heading_to_hospital'].includes(selectedCase.status)
    const key = `${selectedCase.id}:${activeRoute?.hospitalId || activeRoute?.label}:${selectedCase.status}`
    if (isMovingCase && autoPlayedCaseRef.current !== key) {
      autoPlayedCaseRef.current = key
      setProgress(0)
      setPlaying(true)
    }
  }, [selectedCase?.id, selectedCase?.status, activeRoute?.hospitalId, activeRoute?.label, activePolyline.length, reduceMotion])

  useEffect(() => {
    if (!playing || reduceMotion || activePolyline.length < 2) {
      cancelAnimationFrame(rafRef.current)
      return
    }
    lastFrameRef.current = performance.now()
    const tick = (now: number) => {
      const dt = now - lastFrameRef.current
      lastFrameRef.current = now
      setProgress((prev) => {
        const next = prev + (dt * speed) / previewDurationMs
        if (next >= 1) {
          setPlaying(false)
          if (
            liveTrackingTarget &&
            selectedCase?.id === liveTrackingTarget.caseId &&
            completedTripRef.current !== liveTrackingTarget.caseId
          ) {
            completedTripRef.current = liveTrackingTarget.caseId
            void api
              .advanceControlRoomCaseStatus(liveTrackingTarget.caseId, 'completed')
              .then(() => api.listControlRoomCases().then(setCases))
              .catch(() => undefined)
          }
          return 1
        }
        return next
      })
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [playing, speed, reduceMotion, previewDurationMs, activePolyline.length])

  const startOrTogglePlay = () => {
    if (activePolyline.length < 2) return
    if (reduceMotion) {
      setProgress(1)
      setPlaying(false)
      showToast('Animation is off (Reduce motion), so the full route is shown.')
      return
    }
    if (playing) {
      setPlaying(false)
    } else {
      if (progress >= 1) setProgress(0)
      setPlaying(true)
    }
  }

  const replayPreview = () => {
    if (activePolyline.length < 2) return
    if (reduceMotion) {
      setProgress(1)
      setPlaying(false)
      showToast('Animation is off (Reduce motion), so the full route is shown.')
      return
    }
    setProgress(0)
    setPlaying(true)
  }

  const toggleNeed = (id: HospitalNeed) => {
    setNeeds((prev) => (prev.includes(id) ? prev.filter((n) => n !== id) : [...prev, id]))
  }

  const interp = interpolateAlongRoad(activePolyline, cum, total, progress)
  const coveredPolyline = useMemo(() => {
    if (!interp || activePolyline.length < 2) return []
    return activePolyline.slice(0, interp.idx + 1).concat([interp.pos])
  }, [activePolyline, interp])

  const totalKm = total > 0 ? total / 1000 : activeRoute?.distanceKm || 0
  const coveredKm = (totalKm * progress).toFixed(2)

  const filteredHospitals = useMemo(() => {
    const q = hospSearch.trim().toLowerCase()
    const list = hospitals.filter((h) => {
      if (!q) return true
      return (
        h.name.toLowerCase().includes(q) ||
        (h.address || '').toLowerCase().includes(q) ||
        (h.category || '').toLowerCase().includes(q)
      )
    })
    return [...list].sort((a, b) => {
      if (hospSort === 'beds') return (b.beds ?? -1) - (a.beds ?? -1)
      if (hospSort === 'icu') return (b.icuBeds ?? -1) - (a.icuBeds ?? -1)
      return a.name.localeCompare(b.name)
    })
  }, [hospitals, hospSearch, hospSort])

  const nearestMapHospitals = useMemo(() => {
    const origin: [number, number] = [pickup.lat, pickup.lng]
    return hospitals
      .filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lng) && h.id !== activeRoute?.hospitalId && h.name !== activeRoute?.label)
      .map((h) => ({ h, distM: haversineMeters(origin, [h.lat, h.lng]) }))
      .filter((x) => x.distM <= 15000)
      .sort((a, b) => a.distM - b.distM)
      .slice(0, 25)
  }, [hospitals, pickup.lat, pickup.lng, activeRoute?.hospitalId, activeRoute?.label])

  const totalBedsCount = useMemo(
    () => hospitals.reduce((acc, h) => acc + (h.beds ?? 0), 0),
    [hospitals],
  )
  const totalIcuCount = useMemo(
    () => hospitals.reduce((acc, h) => acc + (h.icuBeds ?? 0), 0),
    [hospitals],
  )

  return (
    <ControlShell
      title="Hospital Routing & Recommendation"
      subtitle="OpenStreetMap Road Routing (A*), Required Capabilities & Shortest-Path Hospital Ranking"
    >
      <div className={`hr-shell ${theme} ${reduceMotion ? 'reduce-motion' : ''}`}>
        <div className="hr-topbar">
          <div className="hr-case-picker">
            <label htmlFor="hr-case-select">Active Emergency Case</label>
            <select
              id="hr-case-select"
              className="hr-case-select"
              value={selectedCaseId}
              onChange={(e) => handleSelectCase(e.target.value)}
            >
              {cases.length === 0 && <option value="">Demo Bengaluru Pickup (12.9716, 77.5946)</option>}
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id} · {c.type.toUpperCase()} ({c.severity}) — {c.reporterName} [{c.status}]
                </option>
              ))}
            </select>
          </div>
          <div className="hr-toolbar-actions">
            <span className={`hr-service-pill ${serviceStatus === 'offline' ? 'offline' : ''}`}>
              <span className="hr-service-dot" />
              Service: {serviceStatus}
            </span>
            <button
              type="button"
              className={`hr-top-btn ${reduceMotion ? 'active' : ''}`}
              aria-pressed={reduceMotion}
              onClick={toggleReduceMotion}
            >
              {reduceMotion ? '✓ Reduce motion' : 'Reduce motion'}
            </button>
            <button type="button" className="hr-top-btn" onClick={() => setShowAbout(true)}>
              ⓘ About
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={theme === 'dark'}
              aria-label="Toggle Light or Dark mode"
              className={`hr-theme-switch ${theme === 'dark' ? 'is-dark' : ''}`}
              onClick={(e) => {
                if ((e.currentTarget as HTMLButtonElement).dataset.swiped === '1') {
                  ;(e.currentTarget as HTMLButtonElement).dataset.swiped = '0'
                  return
                }
                toggleTheme()
              }}
              onPointerDown={(e) => {
                ;(e.currentTarget as HTMLButtonElement).dataset.startX = String(e.clientX)
                ;(e.currentTarget as HTMLButtonElement).dataset.swiped = '0'
              }}
              onPointerUp={(e) => {
                const startX = Number((e.currentTarget as HTMLButtonElement).dataset.startX || e.clientX)
                const dx = e.clientX - startX
                if (Math.abs(dx) > 18) {
                  ;(e.currentTarget as HTMLButtonElement).dataset.swiped = '1'
                  const wantDark = dx > 0
                  if ((wantDark && theme !== 'dark') || (!wantDark && theme !== 'light')) {
                    toggleTheme()
                  }
                }
              }}
            >
              <span className="hr-theme-thumb" aria-hidden="true" />
              <span className={`hr-theme-option ${theme === 'light' ? 'active' : ''}`}>☀️ Light</span>
              <span className={`hr-theme-option ${theme === 'dark' ? 'active' : ''}`}>🌙 Dark</span>
            </button>
          </div>
        </div>

        <div className="hr-subtabs" role="tablist" aria-label="Hospital Routing Views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'recommend'}
            className={`hr-subtab ${activeTab === 'recommend' ? 'active' : ''}`}
            onClick={() => setActiveTab('recommend')}
          >
            ⇄ Recommend
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'hospitals'}
            className={`hr-subtab ${activeTab === 'hospitals' ? 'active' : ''}`}
            onClick={() => setActiveTab('hospitals')}
          >
            ☰ Hospitals ({hospitals.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'overview'}
            className={`hr-subtab ${activeTab === 'overview' ? 'active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            ⊞ Overview
          </button>
        </div>

        {activeTab === 'recommend' && (
        <div className="hr-grid">
          {/* LEFT: Pickup & Clinical Needs */}
          <div className="hr-card">
            <h2 className="hr-intake-title">Pickup &amp; clinical needs</h2>
            <div className="hr-section-label">Pickup Point</div>
            <p className="hr-hint">
              Choose a landmark, type coordinates, or click / drag the pin on the map.
            </p>
            <div className="hr-preset-row" role="group" aria-label="Quick pickup points">
              {PICKUP_PRESETS.map((preset) => {
                const isActive = pickupLabel === preset.name
                return (
                  <button
                    key={preset.name}
                    type="button"
                    className={`hr-preset-pill ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      const pt = { lat: preset.lat, lng: preset.lng }
                      updatePickupState(pt, preset.name)
                      void runRecommend(selectedCase?.id, pt, selectedCase?.type, selectedCase?.severity, needs, maxAlternatives)
                    }}
                  >
                    {preset.name}
                  </button>
                )
              })}
            </div>

            <div className="hr-coord-row">
              <label className="hr-coord-field">
                Latitude
                <input
                  type="text"
                  inputMode="decimal"
                  className="hr-coord-input"
                  value={latInput}
                  onChange={(e) => {
                    setLatInput(e.target.value)
                    setPickupLabel('Custom coordinates')
                  }}
                  placeholder="12.9716"
                />
              </label>
              <label className="hr-coord-field">
                Longitude
                <input
                  type="text"
                  inputMode="decimal"
                  className="hr-coord-input"
                  value={lngInput}
                  onChange={(e) => {
                    setLngInput(e.target.value)
                    setPickupLabel('Custom coordinates')
                  }}
                  placeholder="77.6412"
                />
              </label>
            </div>

            <button
              type="button"
              className="hr-btn-ghost"
              onClick={() => setUseCenterNonce((n) => n + 1)}
            >
              ⌖ Use map centre
            </button>

            <p className="hr-origin-summary">
              Pickup: <strong>{pickupLabel}</strong> ({pickup.lat.toFixed(5)}, {pickup.lng.toFixed(5)})
            </p>
            {coordError && (
              <div style={{ fontSize: '0.76rem', color: '#ef4444', fontWeight: 600 }}>{coordError}</div>
            )}

            <div className="hr-section-label" style={{ marginTop: '4px' }}>Required Capabilities (Optional)</div>
            {selectedCase && (
              <p className="hr-hint" style={{ marginTop: '-4px', marginBottom: '6px' }}>
                Auto-selected for {selectedCase.type.toUpperCase()} ({selectedCase.severity}): {needs.length > 0 ? needs.join(', ') : 'None'}. Click any to adjust.
              </p>
            )}
            <div className="hr-cap-list">
              {CAPABILITY_OPTIONS.map((cap) => {
                const active = needs.includes(cap.id)
                return (
                  <button
                    key={cap.id}
                    type="button"
                    className={`hr-cap-item ${active ? 'active' : ''}`}
                    onClick={() => toggleNeed(cap.id)}
                  >
                    <span className="hr-cap-left">
                      <span className="hr-cap-check">{active ? '✓' : ''}</span>
                      <span>{cap.label}</span>
                    </span>
                    <span className="hr-cap-code">{cap.id}</span>
                  </button>
                )
              })}
            </div>

            <div className="hr-alt-row">
              <span>Alternatives to show</span>
              <select
                className="hr-alt-select"
                value={maxAlternatives}
                onChange={(e) => setMaxAlternatives(Number(e.target.value))}
              >
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
              </select>
            </div>

            <button
              type="button"
              className="hr-btn-purple"
              disabled={loading}
              onClick={() => {
                const valid = parseManualCoords()
                if (!valid) return
                setPickup(valid)
                void runRecommend(
                  selectedCase?.id,
                  valid,
                  selectedCase?.type,
                  selectedCase?.severity,
                  needs,
                  maxAlternatives,
                )
              }}
            >
              {loading ? 'Calculating shortest path...' : '⇄ Find hospital & route'}
            </button>

            <button
              type="button"
              className="hr-btn-ghost"
              onClick={() => {
                const resetNeeds = defaultNeedsForCase(selectedCase?.type, selectedCase?.severity)
                setNeeds(resetNeeds)
                const basePickup = selectedCase ? { lat: selectedCase.pickup.lat, lng: selectedCase.pickup.lng } : BENGALURU_DEFAULT
                updatePickupState(basePickup, selectedCase?.pickup.address || selectedCase?.id || 'Bengaluru')
                void runRecommend(selectedCase?.id, basePickup, selectedCase?.type, selectedCase?.severity, resetNeeds, maxAlternatives)
              }}
            >
              Reset to case defaults
            </button>
          </div>

          {/* CENTER: Map + Smooth 60fps Route Preview */}
          <div className={`hr-card hr-map-card ${isFullscreen ? 'fullscreen' : ''}`}>
            <div className="hr-map-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span className="hr-section-label">Bengaluru Road Map</span>
                <span className="hr-pill">DEMO DATA · ESTIMATED ETA</span>
              </div>
              <div className="hr-map-tools">
                <button
                  type="button"
                  className={`hr-tool-btn ${showHospitals ? 'active' : ''}`}
                  onClick={() => setShowHospitals((v) => !v)}
                >
                  Hospitals
                </button>
                <button type="button" className="hr-tool-btn" onClick={() => setFitNonce((n) => n + 1)}>
                  Fit route
                </button>
                <button type="button" className="hr-tool-btn" onClick={() => setRecentreNonce((n) => n + 1)}>
                  Recentre
                </button>
                <button
                  type="button"
                  className={`hr-tool-btn ${isFullscreen ? 'active' : ''}`}
                  title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'}
                  onClick={() => setIsFullscreen((v) => !v)}
                >
                  {isFullscreen ? '✕ Exit' : '⛶'}
                </button>
              </div>
            </div>

            <div className="hr-map-wrap">
              {motionNotice && <div className="hr-motion-toast">{motionNotice}</div>}
              <MapContainer center={[pickup.lat, pickup.lng]} zoom={13} style={{ height: '100%', width: '100%' }}>
                <TileLayer
                  attribution="&copy; OpenStreetMap contributors"
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <MapController
                  polyline={activePolyline}
                  center={pickup}
                  fitNonce={fitNonce}
                  recentreNonce={recentreNonce}
                  useCenterNonce={useCenterNonce}
                  isFullscreen={isFullscreen}
                  reduceMotion={reduceMotion}
                  onPickPoint={(pt) => {
                    updatePickupState(pt, 'Pin on map')
                    void runRecommend(selectedCase?.id, pt, selectedCase?.type, selectedCase?.severity, needs, maxAlternatives)
                  }}
                  onUseMapCenter={(pt) => {
                    updatePickupState(pt, 'Map centre')
                    void runRecommend(selectedCase?.id, pt, selectedCase?.type, selectedCase?.severity, needs, maxAlternatives)
                  }}
                />

                {/* Draggable Pickup Pin */}
                <Marker
                  position={[pickup.lat, pickup.lng]}
                  icon={pickupPinIcon}
                  draggable
                  zIndexOffset={800}
                  eventHandlers={{
                    dragend: (e) => {
                      const pos = (e.target as L.Marker).getLatLng()
                      const pt = { lat: pos.lat, lng: pos.lng }
                      updatePickupState(pt, 'Dragged pin')
                      void runRecommend(selectedCase?.id, pt, selectedCase?.type, selectedCase?.severity, needs, maxAlternatives)
                    },
                  }}
                >
                  <Popup>
                    <strong>Pickup: {pickupLabel}</strong>
                    <br />
                    {pickup.lat.toFixed(5)}, {pickup.lng.toFixed(5)}
                  </Popup>
                </Marker>

                {/* Nearest Hospitals Around Pickup */}
                {showHospitals &&
                  nearestMapHospitals.map(({ h, distM }) => (
                    <Marker key={h.id} position={[h.lat, h.lng]} icon={hospitalBgIcon} zIndexOffset={420}>
                      <Popup>
                        <strong>{h.name}</strong>
                        <br />
                        {(distM / 1000).toFixed(2)} km from pickup · Status: {h.capacityStatus}
                      </Popup>
                    </Marker>
                  ))}

                {/* Highlighted Destination Hospital Pin (Clearly Visible!) */}
                {activeRoute && (
                  <Marker
                    position={[activeRoute.lat, activeRoute.lng]}
                    icon={hospitalDestIcon}
                    zIndexOffset={1000}
                  >
                    <Tooltip permanent direction="top" offset={[0, -22]}>
                      Recommended: {activeRoute.label}
                    </Tooltip>
                    <Popup>
                      <strong>{activeRoute.label}</strong>
                      <br />
                      Status: Recommended Destination
                      <br />
                      {activeRoute.etaMin} min ETA · {activeRoute.distanceKm} km
                    </Popup>
                  </Marker>
                )}

                {/* 3-Layer Route Line: Glow Halo + Main Purple Road + Covered Travelled Highlight */}
                {activePolyline.length >= 2 && (
                  <>
                    <Polyline
                      positions={activePolyline}
                      pathOptions={{ color: '#8b5cf6', weight: 12, opacity: 0.25, lineCap: 'round' }}
                    />
                    <Polyline
                      positions={activePolyline}
                      pathOptions={{ color: '#7c3aed', weight: 5, opacity: 0.95, lineCap: 'round', lineJoin: 'round' }}
                    />
                    {coveredPolyline.length >= 2 && (
                      <Polyline
                        positions={coveredPolyline}
                        pathOptions={{ color: '#ddd6fe', weight: 4, opacity: 1, lineCap: 'round' }}
                      />
                    )}
                  </>
                )}

                {/* Clearly Visible Travelling Ambulance Marker */}
                {interp && (
                  <Marker position={interp.pos} icon={ambulanceMovingIcon} zIndexOffset={1200}>
                    <Tooltip direction="top" offset={[0, -22]}>
                      {liveTrackingTarget && liveTrackingTarget.caseId === selectedCase?.id
                        ? `Live Tracking → ${liveTrackingTarget.hospitalName} (${Math.round(progress * 100)}%)`
                        : `${selectedCase?.ambulance?.label || 'Route Preview Unit'} (${Math.round(progress * 100)}%)`}
                    </Tooltip>
                    <Popup>
                      <strong>{selectedCase?.ambulance?.label || 'Route Preview'}</strong>
                      {selectedCase?.ambulance?.vehicleNumber ? (
                        <>
                          <br />
                          Reg: {selectedCase.ambulance.vehicleNumber}
                        </>
                      ) : null}
                      <br />
                      {liveTrackingTarget && liveTrackingTarget.caseId === selectedCase?.id
                        ? `Live Tracking → ${liveTrackingTarget.hospitalName}`
                        : `Status: ${selectedCase ? selectedCase.status.replace(/_/g, ' ') : 'Preview'}`}
                      <br />
                      Progress: {Math.round(progress * 100)}% ({coveredKm} / {totalKm.toFixed(2)} km)
                    </Popup>
                  </Marker>
                )}
              </MapContainer>

              {activeRoute && activePolyline.length >= 2 && (() => {
                const isLiveTrip = Boolean(liveTrackingTarget && liveTrackingTarget.caseId === selectedCase?.id)
                const remainingKm = Math.max(0, totalKm - Number(coveredKm)).toFixed(2)
                const remainingMin = Math.max(0, activeRoute.etaMin * (1 - progress)).toFixed(1)
                return (
                <div className="hr-scrubber">
                  <div className="hr-scrubber-top">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                      {isLiveTrip ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: progress >= 1 ? '#0ea5e9' : '#10b981',
                            color: '#052e16',
                            fontWeight: 800,
                            fontSize: '11px',
                            letterSpacing: '0.04em',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                          }}
                        >
                          {progress >= 1 ? 'ARRIVED' : '● LIVE TRACKING'}
                        </span>
                      ) : (
                        <strong>ROUTE PREVIEW</strong>
                      )}
                      <span>
                        🚑 {selectedCase?.ambulance?.label || ''} → 🏥 {activeRoute.label}
                      </span>
                    </span>
                    <span>
                      {isLiveTrip
                        ? progress >= 1
                          ? `Arrived at ${activeRoute.label} (${totalKm.toFixed(2)} km)`
                          : `${remainingMin} min left · ${remainingKm} km remaining (${Math.round(progress * 100)}%)`
                        : `${Math.round(progress * 100)}% of route · ${coveredKm} of ${totalKm.toFixed(2)} km`}
                    </span>
                  </div>
                  <div className="hr-scrubber-controls">
                    <button
                      type="button"
                      className="hr-scrubber-btn"
                      aria-label={playing ? 'Pause route preview' : 'Play route preview'}
                      onClick={startOrTogglePlay}
                    >
                      {playing ? '⏸' : '▶'}
                    </button>
                    <button
                      type="button"
                      className="hr-scrubber-btn"
                      aria-label="Replay route preview"
                      onClick={replayPreview}
                    >
                      ↺
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1000}
                      value={Math.round(progress * 1000)}
                      onChange={(e) => {
                        setPlaying(false)
                        setProgress(Number(e.target.value) / 1000)
                      }}
                      className="hr-scrubber-slider"
                    />
                    <button
                      type="button"
                      className="hr-tool-btn"
                      onClick={() => setSpeed((s) => (s === 1 ? 2 : s === 2 ? 4 : 1))}
                    >
                      {speed}x
                    </button>
                  </div>
                </div>
                )
              })()}
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--hr-muted)' }}>
              Click anywhere on the map to test another pickup coordinate, or press ▶ / ↺ to watch the ambulance travel along the road.
            </div>
          </div>

          {/* RIGHT: Recommendation & Alternatives */}
          <div className="hr-card hr-card-rec">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '1.05rem', fontWeight: 700 }}>Recommendation</span>
            </div>

            {error && (
              <div style={{ padding: '10px', borderRadius: '10px', background: 'rgba(239,68,68,0.14)', color: '#ef4444', fontSize: '0.82rem' }}>
                {error}
              </div>
            )}

            {result?.recommended.bedDataStale && (
              <div className="hr-stale-banner">
                ⚠ <strong>Bed data may be out of date.</strong> Hospital bed counts may be outdated (older than 60 minutes).
              </div>
            )}

            {result && (() => {
              const activeDest = selectedDestination || result.recommended
              const isCustomSelection = activeDest.hospitalId !== result.recommended.hospitalId
              return (
              <>
                <div className="hr-rec-box">
                  <div className="hr-rec-tag">
                    {isCustomSelection ? 'SELECTED ALTERNATIVE HOSPITAL' : 'RECOMMENDED'}
                  </div>
                  <div className="hr-rec-title">{activeDest.name}</div>
                  <div className="hr-metrics">
                    <div>
                      <div className="hr-metric-val">{activeDest.etaMin} min</div>
                      <div className="hr-metric-sub">Estimated ETA</div>
                    </div>
                    <div>
                      <div className="hr-metric-val">{activeDest.distanceKm} km</div>
                      <div className="hr-metric-sub">Road distance</div>
                    </div>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--hr-subtle)' }}>{activeDest.reason}</div>
                  <div className="hr-badges">
                    <span className="hr-pill">DEMO DATA</span>
                    {activeDest.bedDataStale && <span className="hr-pill amber">BED DATA MAY BE STALE</span>}
                  </div>

                  {selectedCase && (
                    <button
                      type="button"
                      className="hr-btn-purple"
                      style={{ marginTop: '6px' }}
                      onClick={() => void handleSendPreAlert()}
                    >
                      Send Pre-Alert to {activeDest.name} ({selectedCase.id})
                    </button>
                  )}
                  {isCustomSelection && (
                    <button
                      type="button"
                      className="hr-btn-ghost"
                      onClick={() => {
                        setSelectedDestination(result.recommended)
                        setPreAlertStatus(null)
                        setActiveRoute({
                          label: result.recommended.name,
                          hospitalId: result.recommended.hospitalId,
                          lat: result.recommended.lat,
                          lng: result.recommended.lng,
                          distanceKm: result.route.distanceKm,
                          etaMin: result.route.etaMin,
                          polyline: result.route.polyline,
                        })
                        setProgress(1)
                        setFitNonce((n) => n + 1)
                      }}
                    >
                      Revert to top recommended ({result.recommended.name})
                    </button>
                  )}
                  {preAlertStatus && (
                    <div style={{ fontSize: '0.78rem', color: '#10b981', fontWeight: 700 }}>{preAlertStatus}</div>
                  )}
                </div>

                {activeRoute && activeRoute.label !== activeDest.name && (
                  <button
                    type="button"
                    className="hr-btn-ghost"
                    onClick={() => {
                      setActiveRoute({
                        label: activeDest.name,
                        hospitalId: activeDest.hospitalId,
                        lat: activeDest.lat ?? result.recommended.lat,
                        lng: activeDest.lng ?? result.recommended.lng,
                        distanceKm: activeDest.distanceKm,
                        etaMin: activeDest.etaMin,
                        polyline: result.route.polyline,
                      })
                      setProgress(1)
                      setFitNonce((n) => n + 1)
                    }}
                  >
                    Show selected route again
                  </button>
                )}

                <div className="hr-section-label">Alternatives ({result.alternatives.length})</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', overflowY: 'auto' }}>
                  {result.alternatives.map((alt) => {
                    const isSelected = activeDest.hospitalId === alt.hospitalId
                    return (
                      <div
                        key={alt.hospitalId}
                        className="hr-alt-card"
                        style={
                          isSelected
                            ? { borderColor: '#8b5cf6', background: 'var(--hr-accent-soft)' }
                            : undefined
                        }
                      >
                        <div className="hr-alt-head">
                          <span className="hr-alt-name">{alt.name}</span>
                          <span className="hr-alt-meta">
                            {alt.etaMin} min · {alt.distanceKm} km
                          </span>
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--hr-muted)' }}>{alt.reason}</div>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '2px' }}>
                          <button
                            type="button"
                            className="hr-tool-btn"
                            onClick={() => void handleShowAlternativeRoute(alt, false)}
                          >
                            Show route
                          </button>
                          <button
                            type="button"
                            className={`hr-tool-btn ${isSelected ? 'active' : ''}`}
                            onClick={() => void handleShowAlternativeRoute(alt, true)}
                          >
                            {isSelected ? '✓ Selected' : 'Select Hospital'}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </>
              )
            })()}
          </div>
        </div>
        )}

        {activeTab === 'hospitals' && (
          <div className="hr-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <strong style={{ fontSize: '1.1rem' }}>Hospitals</strong>
                <div style={{ fontSize: '0.8rem', color: 'var(--hr-muted)' }}>
                  Hospitals supplied by the backend directory ({filteredHospitals.length} shown).
                </div>
              </div>
              <span className="hr-pill amber">DEMO DATA — beds &amp; ICU counts are demo values</span>
            </div>

            <div className="hr-hosp-toolbar">
              <input
                type="search"
                className="hr-search-input"
                placeholder="Search by hospital name, address, or category..."
                value={hospSearch}
                onChange={(e) => setHospSearch(e.target.value)}
              />
              <select
                className="hr-alt-select"
                value={hospSort}
                onChange={(e) => setHospSort(e.target.value as 'name' | 'beds' | 'icu')}
              >
                <option value="name">Sort: Name (A–Z)</option>
                <option value="beds">Sort: Most beds</option>
                <option value="icu">Sort: Most ICU beds</option>
              </select>
              <button
                type="button"
                className="hr-tool-btn"
                onClick={() => {
                  setHospSearch('')
                  setHospSort('name')
                }}
              >
                Reset filters
              </button>
            </div>

            <div className="hr-hosp-grid">
              {filteredHospitals.slice(0, 60).map((h) => (
                <div key={h.id} className="hr-hosp-card">
                  <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>{h.name}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--hr-muted)' }}>
                    {h.address || `${h.lat.toFixed(4)}, ${h.lng.toFixed(4)}`}
                  </div>
                  <div className="hr-badges" style={{ marginTop: '4px' }}>
                    <span className="hr-pill">Status: {h.capacityStatus}</span>
                    {typeof h.beds === 'number' && <span className="hr-pill">Beds: {h.beds}</span>}
                    {typeof h.icuBeds === 'number' && <span className="hr-pill purple">ICU: {h.icuBeds}</span>}
                  </div>
                  <button
                    type="button"
                    className="hr-tool-btn"
                    style={{ alignSelf: 'flex-start', marginTop: '4px' }}
                    onClick={() => {
                      setActiveTab('recommend')
                      void handleShowAlternativeRoute({
                        hospitalId: h.id,
                        name: h.name,
                        lat: h.lat,
                        lng: h.lng,
                        distanceKm: 0,
                        etaMin: 0,
                        reason: 'Selected from Hospitals explorer',
                        bedDataStale: false,
                      })
                    }}
                  >
                    Route from pickup →
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'overview' && (
          <div className="hr-card">
            <div>
              <strong style={{ fontSize: '1.1rem' }}>Overview</strong>
              <div style={{ fontSize: '0.82rem', color: 'var(--hr-muted)' }}>
                Summary of the routing engine, hospital dataset, and latest recommendation request.
              </div>
            </div>
            <div className="hr-overview-grid">
              <div className="hr-stat-box">
                <span className="hr-section-label">Active Routing Engine</span>
                <strong style={{ fontSize: '1.2rem' }}>{result?.source || 'python_astar'}</strong>
                <span style={{ fontSize: '0.76rem', color: 'var(--hr-muted)' }}>
                  Assumed speed: {result?.assumptions?.average_speed_kmh ?? 35} km/h · Live traffic: No
                </span>
              </div>
              <div className="hr-stat-box">
                <span className="hr-section-label">Directory Hospitals</span>
                <strong style={{ fontSize: '1.2rem' }}>{hospitals.length}</strong>
                <span style={{ fontSize: '0.76rem', color: 'var(--hr-muted)' }}>
                  Total reported beds: {totalBedsCount} · ICU beds: {totalIcuCount}
                </span>
              </div>
              <div className="hr-stat-box">
                <span className="hr-section-label">Latest Recommendation</span>
                <strong style={{ fontSize: '1.05rem' }}>{result?.recommended.name || 'Not run yet'}</strong>
                <span style={{ fontSize: '0.76rem', color: 'var(--hr-muted)' }}>
                  {result ? `${result.recommended.etaMin} min ETA · ${result.recommended.distanceKm} km` : 'Run Recommend to see metrics'}
                </span>
              </div>
              <div className="hr-stat-box">
                <span className="hr-section-label">Last Request Latency</span>
                <strong style={{ fontSize: '1.2rem' }}>{roundTripMs !== null ? `${roundTripMs} ms` : '—'}</strong>
                <span style={{ fontSize: '0.76rem', color: 'var(--hr-muted)' }}>
                  Endpoint: POST /routing/recommend-hospital
                </span>
              </div>
            </div>
            <div className="hr-stale-banner">
              <strong>Prototype Scope &amp; Assumptions:</strong> Routes use OpenStreetMap road geometry (Python A* inside the
              Bengaluru graph box, OSRM road fallback outside it). ETAs are estimated from road distance without live traffic.
            </div>
          </div>
        )}

        <div className="hr-footer-bar">
          <span>
            DEMO DATA · Estimated ETA at {result?.assumptions?.average_speed_kmh ?? 35} km/h · live traffic: no · routing:{' '}
            {result?.source || 'python_astar'}
          </span>
          <span>
            {roundTripMs !== null
              ? `Last request: POST /routing/recommend-hospital → 200 · ${roundTripMs} ms`
              : 'Ready'}
          </span>
        </div>

        {showAbout && (
          <div className="hr-about-backdrop" onClick={() => setShowAbout(false)}>
            <div className="hr-about-modal" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: '1.05rem' }}>About Hospital Routing &amp; Recommendation</strong>
                <button type="button" className="hr-tool-btn" onClick={() => setShowAbout(false)}>
                  ✕
                </button>
              </div>
              <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--hr-subtle)', lineHeight: 1.5 }}>
                This module computes road-network shortest paths using <strong>A*</strong> on the Bengaluru OpenStreetMap
                graph (with automatic <strong>OSRM road fallback</strong> for coordinates outside the local graph box) and
                ranks hospitals by required medical capabilities, operational status, bed telemetry freshness, and estimated
                travel time.
              </p>
              <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--hr-muted)', lineHeight: 1.45 }}>
                <strong>Assumptions:</strong> ETAs are estimated from road distance and assumed average speed without live
                traffic. Hospital capacity values are demo data.
              </p>
            </div>
          </div>
        )}
      </div>
    </ControlShell>
  )
}
