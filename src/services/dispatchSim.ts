/**
 * Emergency dispatch simulation shared by the Ambulance Dispatch page and Live Tracking.
 *
 * Both pages use the same backend-confirmed ambulance assignment, Dijkstra road
 * routing and movement model. The route is planned only after the dispatch engine
 * records the accepted driver. The user starts/restarts movement with Start Simulation.
 * The workflow timeline then ticks through dispatch, patient arrival and hospital handover.
 *
 * The real ETA (with live traffic when a TomTom / Google key is set) is replayed at
 * TRAVEL_SPEEDUP x so the movement is watchable in a demo.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import fleetDataset from '../data/bengaluru_ambulances_demo.json'
import { chooseNearestAmbulance } from './autoDispatch'
import { computeDispatchRoutes, pointAlongPath, type LatLngTuple, type RouteSegment } from './dispatchRouting'
import { haversineM } from './roadGraph'
import type { AssignedAmbulance, Hospital } from '../types/contract'

/** Gap between two ticked steps. */
export const STEP_MS = 2500
export const STEP_COUNT = 8
/** The real drive time is replayed this many times faster. */
export const TRAVEL_SPEEDUP = 20
export const MIN_TRAVEL_MS = 12_000
export const MAX_TRAVEL_MS = 40_000
/** Used only when no ambulance / route could be planned. */
const FALLBACK_TRAVEL_MS = 15_000
export const NEARBY_AMBULANCE_COUNT = 10

export interface FleetAmbulance {
  id: string
  label: string
  vehicleNumber: string
  driver: string
  driverFirstName: string
  type: string
  lat: number
  lng: number
  status: string
}

type RawAmbulance = { id: string; label?: string; vehicleNumber?: string; driver?: string; driverFirstName?: string; type?: string; lat: number; lng: number; status?: string }

let fleetCache: FleetAmbulance[] | null = null
export function demoFleet(): FleetAmbulance[] {
  if (!fleetCache) {
    fleetCache = (fleetDataset as RawAmbulance[])
      .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lng))
      .map((a, i) => ({
        id: a.id,
        label: a.label || a.id,
        vehicleNumber: a.vehicleNumber || `DEMO-${i + 1}`,
        driver: a.driver || a.driverFirstName || `Demo Driver ${i + 1}`,
        driverFirstName: a.driverFirstName || a.driver || `Driver ${i + 1}`,
        type: a.type === 'ALS' ? 'Advanced Life Support (ALS)' : a.type === 'BLS' ? 'Basic Life Support (BLS)' : 'Patient Transport',
        lat: a.lat, lng: a.lng,
        status: a.status === 'Offline' ? 'Offline' : a.status === 'On assignment' ? 'On assignment' : 'Available',
      }))
  }
  return fleetCache
}

/** The N available ambulances closest (straight line) to a point. */
export function nearbyAmbulances(p: { lat: number; lng: number }, n = NEARBY_AMBULANCE_COUNT): Array<FleetAmbulance & { km: number }> {
  return demoFleet()
    .filter((a) => a.status === 'Available')
    .map((a) => ({ ...a, km: haversineM(p.lat, p.lng, a.lat, a.lng) / 1000 }))
    .sort((a, b) => a.km - b.km)
    .slice(0, n)
}

export interface DispatchPlan {
  ambulance: FleetAmbulance
  points: LatLngTuple[]
  segments: RouteSegment[]
  distanceKm: number
  /** drive time (minutes) incl. traffic */
  etaMin: number
  /** how the real drive time is replayed on screen */
  travelMs: number
  method: 'dijkstra' | 'osrm-fallback'
  /** units compared by Dijkstra when choosing the ambulance */
  considered: number
  trafficLive: boolean
  trafficDelayMin: number
  trafficLabel: string
}

export interface HospitalLeg {
  points: LatLngTuple[]
  segments: RouteSegment[]
  distanceKm: number
  etaMin: number
  travelMs: number
  method: 'dijkstra' | 'osrm-fallback'
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const planCache = new Map<string, DispatchPlan | null>()
const planPending = new Map<string, Promise<DispatchPlan | null>>()

/**
 * Fast public-road fallback used when Overpass is unavailable. This keeps the demo
 * dispatch usable instead of leaving the assignment spinner running indefinitely.
 */
async function fetchOsrmLeg(from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<{ points: LatLngTuple[]; segments: RouteSegment[]; distanceKm: number; etaMin: number }> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 9000)
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&steps=false`
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) throw new Error(`Road route service returned ${response.status}`)
    const data = await response.json() as { routes?: Array<{ distance: number; duration: number; geometry: { coordinates: [number, number][] } }> }
    const route = data.routes?.[0]
    if (!route?.geometry?.coordinates?.length) throw new Error('No road route returned')
    return {
      points: route.geometry.coordinates.map(([lng, lat]) => [lat, lng] as LatLngTuple),
      segments: [], distanceKm: route.distance / 1000, etaMin: Math.max(1, Math.round(route.duration / 60)),
    }
  } finally { window.clearTimeout(timeout) }
}

/**
 * 1. Dijkstra (travel time) ranks the closest available ambulances -> nearest one is assigned.
 * 2. Dijkstra road route + live traffic (TomTom / Google when keyed) from that ambulance to the emergency.
 * Never rejects: if road geometry cannot be computed, it returns no route rather than drawing a misleading straight line.
 */
function resolveAssignedAmbulance(assigned: AssignedAmbulance): FleetAmbulance | null {
  const matched = demoFleet().find((unit) => unit.id === assigned.id || unit.vehicleNumber === assigned.vehicleNumber)
  const lat = assigned.lat ?? matched?.lat
  const lng = assigned.lng ?? matched?.lng
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return {
    id: assigned.id, label: assigned.label || matched?.label || assigned.id,
    vehicleNumber: assigned.vehicleNumber || matched?.vehicleNumber || 'Not provided',
    driver: assigned.driverFirstName || matched?.driver || 'Assigned driver',
    driverFirstName: assigned.driverFirstName || matched?.driverFirstName || 'Driver',
    type: matched?.type || 'Basic Life Support (BLS)', lat: lat as number, lng: lng as number, status: 'On assignment',
  }
}

export function planDispatch(caseId: string, pickup: { lat: number; lng: number }, createdAtMs: number, assignedAmbulance?: AssignedAmbulance): Promise<DispatchPlan | null> {
  const cacheKey = `${caseId}:${assignedAmbulance?.id || 'auto'}`
  if (planCache.has(cacheKey)) return Promise.resolve(planCache.get(cacheKey) ?? null)
  const pending = planPending.get(cacheKey)
  if (pending) return pending
  const task = (async () => {
    const fleet = demoFleet()
    // Route from the exact backend-accepted ambulance when the dispatch engine
    // has confirmed one. Only non-backend/demo callers use local nearest selection.
    const assignedUnit = assignedAmbulance ? resolveAssignedAmbulance(assignedAmbulance) : null
    if (assignedAmbulance && !assignedUnit) return null
    const immediate = assignedUnit || nearbyAmbulances(pickup, 1)[0]
    if (!immediate) return null
    const choice = assignedUnit ? null : await Promise.race([
      chooseNearestAmbulance(pickup, fleet, undefined, new Date(createdAtMs)).catch(() => null),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4500)),
    ])
    const unit = assignedUnit || (choice && fleet.find((u) => u.id === choice.ambulanceId)) || immediate
    const considered = choice?.considered ?? 1
    try {
      const r = await Promise.race([
        computeDispatchRoutes({ lat: unit.lat, lng: unit.lng }, pickup),
        new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('Dijkstra route timed out')), 5500)),
      ])
      const f = r.fastest
      return {
        ambulance: unit, points: f.points, segments: f.segments, distanceKm: f.distanceKm, etaMin: f.etaMin,
        travelMs: clamp((f.etaMin * 60_000) / TRAVEL_SPEEDUP, MIN_TRAVEL_MS, MAX_TRAVEL_MS),
        method: 'dijkstra' as const, considered,
        trafficLive: Boolean(r.realTraffic), trafficDelayMin: r.realTraffic?.delayMin ?? 0,
        trafficLabel: r.realTraffic ? (r.realTraffic.source === 'google-routes' ? 'Live Google traffic' : 'Live TomTom traffic') : 'Modelled traffic (no live provider reachable)',
      }
    } catch {
      try {
        const road = await fetchOsrmLeg({ lat: unit.lat, lng: unit.lng }, pickup)
        return { ambulance: unit, ...road, travelMs: clamp((road.etaMin * 60_000) / TRAVEL_SPEEDUP, MIN_TRAVEL_MS, MAX_TRAVEL_MS), method: 'osrm-fallback' as const, considered, trafficLive: false, trafficDelayMin: 0, trafficLabel: 'Road route fallback (OSRM)' }
      } catch { return null }
    }
  })().then((plan) => { planCache.set(cacheKey, plan); return plan })
  planPending.set(cacheKey, task)
  task.finally(() => planPending.delete(cacheKey))
  return task
}

/** ms after the case was created at which each of the 8 steps is ticked. */
export function tickOffsets(travelMs: number): number[] {
  const onTheWay = 3 * STEP_MS
  const arrive = onTheWay + travelMs
  return [0, STEP_MS, 2 * STEP_MS, onTheWay, arrive, arrive + STEP_MS, arrive + 2 * STEP_MS, arrive + 3 * STEP_MS]
}

export interface DispatchSim {
  planState: 'loading' | 'ready' | 'none'
  plan: DispatchPlan | null
  /** how many steps are ticked (0..8) */
  ticked: number
  /** absolute time (ms) at which step i was / will be ticked; undefined while unknown */
  tickAt: (i: number) => number | undefined
  /** ms left in the current timed step (undefined while travelling or finished) */
  stepRemainingMs?: number
  assigned: boolean
  moving: boolean
  arrived: boolean
  completed: boolean
  /** 0..1 of the route covered */
  progress: number
  position: LatLngTuple | null
  /** minutes of driving left (real ETA scaled by progress) */
  remainingEtaMin: number | null
  hospitalPlan: HospitalLeg | null
  phase: 'waiting' | 'to-patient' | 'patient-pickup' | 'to-hospital' | 'completed'
  legProgress: number
  startSimulation: () => void
  resetSimulation: () => void
}

export function useDispatchSimulation(input: {
  caseId?: string
  pickup?: { lat: number; lng: number }
  createdAt?: string
  /** stop the clock (cancelled cases) */
  frozen?: boolean
  hospital?: Hospital
  assignedAmbulance?: AssignedAmbulance
  /** Keep the map unassigned until the server confirms the accepted driver. */
  waitForAssignedAmbulance?: boolean
}): DispatchSim {
  const { caseId, createdAt, frozen, hospital, assignedAmbulance, waitForAssignedAmbulance } = input
  const pLat = input.pickup?.lat
  const pLng = input.pickup?.lng
  const createdMs = createdAt ? new Date(createdAt).getTime() : NaN
  const valid = Boolean(caseId) && Number.isFinite(createdMs) && Number.isFinite(pLat) && Number.isFinite(pLng)

  const [plan, setPlan] = useState<DispatchPlan | null>(null)
  const [planState, setPlanState] = useState<'loading' | 'ready' | 'none'>('loading')
  const [hospitalPlan, setHospitalPlan] = useState<HospitalLeg | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [simulationStartMs, setSimulationStartMs] = useState<number | null>(null)
  const [workflowStartMs, setWorkflowStartMs] = useState<number>(() => Date.now())
  // The nearest ambulance is assigned automatically as soon as its route is ready.
  // Movement itself is user-triggered so the Start Simulation button always plays
  // the complete journey instead of inheriting an already-expired case timestamp.
  const timelineStartMs = simulationStartMs ?? 0
  const startSimulation = useCallback(() => setSimulationStartMs(Date.now() - 3 * STEP_MS), [])
  const resetSimulation = useCallback(() => setSimulationStartMs(null), [])

  useEffect(() => {
    if (!valid) { setPlan(null); setPlanState('loading'); return }
    let alive = true
    setPlan(null)
    setPlanState('loading')
    setHospitalPlan(null)
    setSimulationStartMs(null)
    setWorkflowStartMs(Date.now())
    setNow(Date.now())
    if (waitForAssignedAmbulance && !assignedAmbulance) { setPlan(null); setPlanState('loading'); return () => { alive = false } }
    planDispatch(caseId as string, { lat: pLat as number, lng: pLng as number }, createdMs, assignedAmbulance)
      .then((p) => { if (alive) { setPlan(p); setPlanState(p ? 'ready' : 'none') } })
      .catch(() => { if (alive) setPlanState('none') })
    return () => { alive = false }
  }, [valid, caseId, pLat, pLng, createdMs, assignedAmbulance?.id, assignedAmbulance?.vehicleNumber, assignedAmbulance?.lat, assignedAmbulance?.lng, assignedAmbulance?.driverFirstName, waitForAssignedAmbulance])

  useEffect(() => {
    if (!plan || !hospital || !Number.isFinite(hospital.lat) || !Number.isFinite(hospital.lng)) { setHospitalPlan(null); return }
    let alive = true
    setHospitalPlan(null)
    Promise.race([
      computeDispatchRoutes({ lat: pLat as number, lng: pLng as number }, { lat: hospital.lat, lng: hospital.lng }),
      new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('Hospital route timed out')), 5500)),
    ])
      .then((r) => { if (alive) { const f = r.fastest; setHospitalPlan({ points: f.points, segments: f.segments, distanceKm: f.distanceKm, etaMin: f.etaMin, travelMs: clamp((f.etaMin * 60_000) / TRAVEL_SPEEDUP, MIN_TRAVEL_MS, MAX_TRAVEL_MS), method: 'dijkstra' }) } })
      .catch(async () => {
        try {
          const road = await fetchOsrmLeg({ lat: pLat as number, lng: pLng as number }, { lat: hospital.lat, lng: hospital.lng })
          if (alive) setHospitalPlan({ ...road, travelMs: clamp((road.etaMin * 60_000) / TRAVEL_SPEEDUP, MIN_TRAVEL_MS, MAX_TRAVEL_MS), method: 'osrm-fallback' })
        } catch { if (alive) setHospitalPlan(null) }
      })
    return () => { alive = false }
  }, [plan, hospital?.id, hospital?.lat, hospital?.lng, pLat, pLng])

  const travelMs = plan?.travelMs ?? (planState === 'none' ? FALLBACK_TRAVEL_MS : undefined)
  const firstArrivalOffset = travelMs === undefined ? Infinity : 3 * STEP_MS + travelMs
  const secondStartOffset = hospitalPlan ? firstArrivalOffset + STEP_MS : Infinity
  const hospitalArrivalOffset = hospitalPlan ? secondStartOffset + hospitalPlan.travelMs : Infinity
  const finishOffset = hospitalPlan ? hospitalArrivalOffset + STEP_MS : Infinity
  const offsets = useMemo(() => travelMs === undefined ? undefined : [0, STEP_MS, 2 * STEP_MS, 3 * STEP_MS, firstArrivalOffset, secondStartOffset, hospitalArrivalOffset, finishOffset], [travelMs, firstArrivalOffset, secondStartOffset, hospitalArrivalOffset, finishOffset])
  const finishAt = offsets ? timelineStartMs + (hospitalPlan ? offsets[STEP_COUNT - 1] : firstArrivalOffset) : Infinity

  // Dispatch request/assignment stages advance automatically; vehicle movement
  // remains controlled by the Start Simulation buttons.
  useEffect(() => {
    if (!valid || frozen) return
    const timer = window.setInterval(() => setNow(Date.now()), 100)
    return () => window.clearInterval(timer)
  }, [valid, frozen])

  useEffect(() => {
    if (!valid || frozen || simulationStartMs === null) return
    const t = window.setInterval(() => {
      const n = Date.now()
      setNow(n)
      if (n >= finishAt) window.clearInterval(t)
    }, 100)
    setNow(Date.now())
    return () => window.clearInterval(t)
  }, [valid, frozen, finishAt, simulationStartMs])

  return useMemo<DispatchSim>(() => {
    const none: DispatchSim = { planState, plan, ticked: 0, tickAt: () => undefined, assigned: false, moving: false, arrived: false, completed: false, progress: 0, position: null, remainingEtaMin: null, hospitalPlan, phase: 'waiting', legProgress: 0, startSimulation, resetSimulation }
    if (!valid) return none
    const started = simulationStartMs !== null
    const movementElapsed = started ? Math.max(0, now - timelineStartMs) : -1
    const workflowElapsed = Math.max(0, now - workflowStartMs)
    const known = offsets ?? tickOffsets(0).map((v, i) => (i < 4 ? v : Infinity))
    let ticked = 0
    if (started) {
      while (ticked < STEP_COUNT && known[ticked] <= movementElapsed) ticked++
    } else {
      // Automatically progress request -> contacting -> assigned, then wait for
      // the user to start the ambulance movement simulation.
      while (ticked < 3 && known[ticked] <= workflowElapsed) ticked++
    }
    const tickAt = (i: number) => {
      if (started && Number.isFinite(known[i])) return timelineStartMs + known[i]
      if (!started && i < 3 && Number.isFinite(known[i])) return workflowStartMs + known[i]
      return undefined
    }
    const elapsed = started ? movementElapsed : workflowElapsed
    const assigned = Boolean(plan)
    const moving = started && ticked >= 4 && Boolean(plan)
    const startMove = known[3]
    const firstArrival = startMove + (plan?.travelMs ?? 0)
    const secondStart = firstArrival + STEP_MS
    const progress = plan && moving ? clamp((elapsed - startMove) / plan.travelMs, 0, 1) : 0
    const arrived = Boolean(started && plan && elapsed >= firstArrival)
    const secondProgress = hospitalPlan && elapsed >= secondStart ? clamp((elapsed - secondStart) / hospitalPlan.travelMs, 0, 1) : 0
    const inSecondLeg = Boolean(started && hospitalPlan && elapsed >= secondStart)
    const hospitalArrived = Boolean(started && hospitalPlan && elapsed >= secondStart + hospitalPlan.travelMs)
    const completed = Boolean(hospitalArrived && elapsed >= secondStart + hospitalPlan!.travelMs + STEP_MS)
    const position = plan && assigned
      ? inSecondLeg ? pointAlongPath(hospitalPlan!.points, secondProgress) as LatLngTuple
        : pointAlongPath(plan.points, progress) as LatLngTuple
      : null
    const phase: DispatchSim['phase'] = hospitalArrived ? 'completed' : inSecondLeg ? 'to-hospital' : arrived ? 'patient-pickup' : moving ? 'to-patient' : 'waiting'
    const stepRemainingMs = ticked < (started ? STEP_COUNT : 3) && ticked !== 4 && Number.isFinite(known[ticked]) ? Math.max(0, known[ticked] - elapsed) : undefined
    const remainingEtaMin = inSecondLeg && hospitalPlan ? Math.max(0, hospitalPlan.etaMin * (1 - secondProgress)) : plan && assigned ? Math.max(0, plan.etaMin * (1 - progress)) : null
    return {
      planState, plan, ticked, tickAt, stepRemainingMs, assigned, moving: moving && !completed,
      arrived, completed, progress, position, remainingEtaMin, hospitalPlan, phase,
      legProgress: inSecondLeg ? secondProgress : progress, startSimulation, resetSimulation,
    }
  }, [valid, now, timelineStartMs, workflowStartMs, simulationStartMs, offsets, plan, planState, hospitalPlan, startSimulation, resetSimulation])
}
