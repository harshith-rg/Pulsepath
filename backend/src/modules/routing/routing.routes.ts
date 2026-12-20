import { Router } from 'express'
import { z } from 'zod'
import { validate } from '../../middleware/validate'
import { getRoutingProvider } from './router'
import { HaversineProvider } from './providers/haversine'
import { recommendHospital } from './recommend'
import { pool } from '../../db/pool'
import { env } from '../../config/env'
import { notFound } from '../../utils/errors'
import { logger } from '../../utils/logger'
import type { LatLng, RouteResult } from './types'
import type { EmergencyTypeId, Severity } from '../../types/contract'

export const routingRouter = Router()

interface RouteSegment {
  origin: LatLng
  destination: LatLng
  distanceKm: number
  durationMin: number
  polyline: [number, number][]
  source: string
  isRoadRoute: boolean
  assumptions: {
    averageSpeedKmh: number
    liveTraffic: boolean
    routingAlgorithm: string
  }
}

const latLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
})

const routeSchema = z.object({
  from: latLngSchema,
  to: latLngSchema,
})

const calculateRoutesSchema = z.object({
  pickup: latLngSchema,
  ambulanceLoc: latLngSchema.optional(),
  hospitalLoc: latLngSchema.optional(),
  emergencyType: z.string().optional(),
  severity: z.enum(['critical', 'high', 'medium']).optional(),
})

async function fetchOsrmRoadFallback(from: LatLng, to: LatLng): Promise<RouteResult | null> {
  const baseUrl = (env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/+$/, '')
  try {
    const url = `${baseUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) })
    if (!res.ok) return null
    const data: any = await res.json()
    const route = data?.routes?.[0]
    const coords: [number, number][] = route?.geometry?.coordinates || []
    if (!route || coords.length < 2) return null
    const distanceKm = Math.round((route.distance / 1000) * 100) / 100
    const speedKmh = env.ROUTING_SPEED_KMH || 35
    const durationMin = Math.max(1, Math.round((distanceKm / speedKmh) * 60 * 10) / 10)
    return {
      distanceKm,
      durationMin,
      geometry: coords.map(([lng, lat]) => ({ lat, lng })),
      source: 'osrm',
      assumptions: `OpenStreetMap OSRM road route (outside local A* coverage box); estimated at ${speedKmh} km/h without live traffic.`,
    }
  } catch {
    return null
  }
}

async function safeRoute(from: LatLng, to: LatLng): Promise<RouteResult> {
  const provider = getRoutingProvider()
  try {
    const res = await provider.route(from, to)
    if ((res.source === 'haversine' || res.source === 'haversine_fallback') && res.geometry.length <= 2) {
      const road = await fetchOsrmRoadFallback(from, to)
      if (road) return road
    }
    return res
  } catch (err) {
    logger.warn({ err, from, to }, 'Routing provider error; trying OSRM road fallback')
    const road = await fetchOsrmRoadFallback(from, to)
    if (road) return road
    const fallback = new HaversineProvider()
    const res = await fallback.route(from, to)
    res.source = 'haversine_fallback'
    return res
  }
}

// Road-network route from assigned ambulance GPS to the reported emergency.
// The graph is the project's Bengaluru demo road network; ETA is an estimate, not live traffic.
routingRouter.post('/routing/route', validate({ body: routeSchema }), async (req, res, next) => {
  try {
    const from = req.body.from as LatLng
    const to = req.body.to as LatLng
    const result = await safeRoute(from, to)
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// Calculate both Route A (Ambulance -> Pickup) and Route B (Pickup -> Hospital)
routingRouter.post('/routing/calculate-routes', validate({ body: calculateRoutesSchema }), async (req, res, next) => {
  try {
    const { pickup, ambulanceLoc, hospitalLoc, emergencyType, severity } = req.body
    const speedKmh = env.ROUTING_SPEED_KMH || 35

    let routeA: RouteSegment | null = null
    if (ambulanceLoc) {
      const resA = await safeRoute(ambulanceLoc, pickup)
      routeA = {
        origin: ambulanceLoc,
        destination: pickup,
        distanceKm: resA.distanceKm,
        durationMin: resA.durationMin,
        polyline: resA.geometry.map((g) => [g.lat, g.lng]),
        source: resA.source,
        isRoadRoute: resA.source !== 'haversine' && resA.source !== 'haversine_fallback',
        assumptions: {
          averageSpeedKmh: speedKmh,
          liveTraffic: false,
          routingAlgorithm: resA.source,
        },
      }
    }

    let routeB: RouteSegment | null = null
    let targetHospitalLoc = hospitalLoc

    if (!targetHospitalLoc && (emergencyType || severity)) {
      const rec = await recommendHospital({
        pickup,
        emergencyType: (emergencyType || 'other') as EmergencyTypeId,
        severity: (severity || 'medium') as Severity,
      })
      if (rec.recommended?.hospital) {
        targetHospitalLoc = {
          lat: rec.recommended.hospital.lat,
          lng: rec.recommended.hospital.lng,
        }
      }
    }

    if (targetHospitalLoc) {
      const resB = await safeRoute(pickup, targetHospitalLoc)
      routeB = {
        origin: pickup,
        destination: targetHospitalLoc,
        distanceKm: resB.distanceKm,
        durationMin: resB.durationMin,
        polyline: resB.geometry.map((g) => [g.lat, g.lng]),
        source: resB.source,
        isRoadRoute: resB.source !== 'haversine' && resB.source !== 'haversine_fallback',
        assumptions: {
          averageSpeedKmh: speedKmh,
          liveTraffic: false,
          routingAlgorithm: resB.source,
        },
      }
    }

    res.json({
      routeA,
      routeB,
      speedKmh,
    })
  } catch (err) {
    next(err)
  }
})

const ALLOWED_NEEDS = ['ICU', 'TRAUMA', 'CARDIAC', 'NEURO', 'MATERNITY', 'PAEDIATRIC', 'GENERAL'] as const

const recommendHospitalSchema = z.object({
  caseId: z.string().optional(),
  pickup: latLngSchema,
  emergencyType: z.string().optional(),
  severity: z.enum(['critical', 'high', 'medium']).optional(),
  needs: z.array(z.enum(ALLOWED_NEEDS)).optional(),
  maxAlternatives: z.number().int().min(0).max(5).optional(),
})

function defaultNeedsForEmergency(emergencyType?: string, severity?: string): string[] {
  const needs = new Set<string>()
  if (severity === 'critical') needs.add('ICU')
  switch ((emergencyType || '').toLowerCase()) {
    case 'cardiac':
      needs.add('CARDIAC')
      needs.add('ICU')
      break
    case 'stroke':
      needs.add('NEURO')
      needs.add('ICU')
      break
    case 'trauma':
    case 'accident':
    case 'fracture':
    case 'fire':
    case 'burn':
      needs.add('TRAUMA')
      break
    default:
      needs.add('GENERAL')
      break
  }
  return Array.from(needs)
}

// Unified hospital recommendation + shortest road path (uses Python FastAPI A* when enabled, falls back to Node recommendHospital)
routingRouter.post('/routing/recommend-hospital', validate({ body: recommendHospitalSchema }), async (req, res, next) => {
  try {
    const { caseId, pickup, emergencyType, severity, needs, maxAlternatives = 3 } = req.body as z.infer<typeof recommendHospitalSchema>
    const resolvedNeeds = needs !== undefined ? needs : defaultNeedsForEmergency(emergencyType, severity)

    const pythonBase = (env.PYTHON_ROUTING_URL || '').replace(/\/+$/, '')
    if (env.ROUTING_PROVIDER === 'python' && pythonBase) {
      try {
        const pyRes = await fetch(`${pythonBase}/recommend-hospital`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            case_id: caseId ?? null,
            origin: pickup,
            needs: resolvedNeeds,
            max_alternatives: maxAlternatives,
          }),
          signal: AbortSignal.timeout(5000),
        })

        if (pyRes.ok) {
          const pyData: any = await pyRes.json()
          if (pyData?.recommended && pyData?.route) {
            return res.json({
              source: 'python_astar',
              needs: resolvedNeeds,
              recommended: {
                hospitalId: pyData.recommended.hospital_id,
                name: pyData.recommended.name,
                lat: pyData.recommended.location?.lat,
                lng: pyData.recommended.location?.lng,
                distanceKm: pyData.recommended.distance_km,
                etaMin: pyData.recommended.eta_min,
                reason: pyData.recommended.reason,
                bedDataStale: Boolean(pyData.recommended.bed_data_stale),
              },
              alternatives: (pyData.alternatives || []).map((a: any) => ({
                hospitalId: a.hospital_id,
                name: a.name,
                distanceKm: a.distance_km,
                etaMin: a.eta_min,
                reason: a.reason,
                bedDataStale: Boolean(a.bed_data_stale),
              })),
              route: {
                toHospitalId: pyData.route.to_hospital_id,
                distanceKm: pyData.route.distance_km,
                etaMin: pyData.route.eta_min,
                polyline: pyData.route.polyline || [],
              },
              warnings: pyData.warnings || [],
              assumptions: pyData.assumptions || {
                eta_method: 'road distance / assumed average speed',
                average_speed_kmh: env.ROUTING_SPEED_KMH || 35,
                live_traffic: false,
                routing_algorithm: 'astar',
              },
            })
          }
        } else {
          logger.warn({ status: pyRes.status }, 'Python /recommend-hospital returned non-OK; falling back to Node recommendHospital')
        }
      } catch (err) {
        logger.warn({ err }, 'Python /recommend-hospital unreachable; falling back to Node recommendHospital')
      }
    }

    const fallback = await recommendHospital({
      pickup,
      emergencyType: (emergencyType || 'other') as EmergencyTypeId,
      severity: (severity || 'medium') as Severity,
      prioritizeNearest: true,
    })

    if (!fallback.recommended) {
      return res.status(422).json({
        error: { code: 'NO_ELIGIBLE_HOSPITAL', message: fallback.reason },
      })
    }

    const top = fallback.recommended
    let finalDistanceKm = top.distanceKm
    let finalEtaMin = top.etaMinutes
    let finalSource = fallback.etaSource
    let finalPolyline: [number, number][] = top.geometry.map((g) => [g.lat, g.lng])

    if (finalSource === 'haversine' || finalSource === 'haversine_fallback' || finalPolyline.length <= 2) {
      const road = await fetchOsrmRoadFallback(pickup, { lat: top.hospital.lat, lng: top.hospital.lng })
      if (road) {
        finalDistanceKm = road.distanceKm
        finalEtaMin = road.durationMin
        finalSource = 'osrm_road_fallback'
        finalPolyline = road.geometry.map((g) => [g.lat, g.lng])
      }
    }

    return res.json({
      source: finalSource,
      needs: resolvedNeeds,
      recommended: {
        hospitalId: top.hospital.id,
        name: top.hospital.name,
        lat: top.hospital.lat,
        lng: top.hospital.lng,
        distanceKm: finalDistanceKm,
        etaMin: finalEtaMin,
        reason: fallback.reason,
        bedDataStale: top.factors.some((f) => f.includes('stale')),
      },
      alternatives: fallback.alternatives.slice(0, maxAlternatives).map((alt) => ({
        hospitalId: alt.hospital.id,
        name: alt.hospital.name,
        lat: alt.hospital.lat,
        lng: alt.hospital.lng,
        distanceKm: alt.distanceKm,
        etaMin: alt.etaMinutes,
        reason: alt.factors.join(', '),
        bedDataStale: alt.factors.some((f) => f.includes('stale')),
      })),
      route: {
        toHospitalId: top.hospital.id,
        distanceKm: finalDistanceKm,
        etaMin: finalEtaMin,
        polyline: finalPolyline,
      },
      warnings: [],
      assumptions: {
        eta_method: 'road distance / assumed average speed',
        average_speed_kmh: env.ROUTING_SPEED_KMH || 35,
        live_traffic: false,
        routing_algorithm: finalSource,
      },
    })
  } catch (err) {
    next(err)
  }
})

// Dynamic case routes: recalculates fresh live Route A & Route B for an emergency case
routingRouter.get('/routing/cases/:id/routes', async (req, res, next) => {
  try {
    const caseIdOrCode = req.params.id
    const dbRes = await pool.query(
      `SELECT e.id, e.case_code, e.status, e.pickup_lat, e.pickup_lng, e.type, e.severity,
              a.lat as amb_lat, a.lng as amb_lng,
              h.lat as hosp_lat, h.lng as hosp_lng, h.name as hosp_name
       FROM emergencies e
       LEFT JOIN ambulances a ON e.assigned_ambulance_id = a.id
       LEFT JOIN hospitals h ON e.hospital_id = h.id
       WHERE e.case_code = $1 OR e.id::text = $1`,
      [caseIdOrCode]
    )

    if (dbRes.rows.length === 0) {
      throw notFound('Emergency case')
    }

    const row = dbRes.rows[0]
    const pickup: LatLng = { lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) }
    const speedKmh = env.ROUTING_SPEED_KMH || 35

    let routeA: RouteSegment | null = null
    if (row.amb_lat != null && row.amb_lng != null) {
      const ambLoc: LatLng = { lat: Number(row.amb_lat), lng: Number(row.amb_lng) }
      const resA = await safeRoute(ambLoc, pickup)
      routeA = {
        origin: ambLoc,
        destination: pickup,
        distanceKm: resA.distanceKm,
        durationMin: resA.durationMin,
        polyline: resA.geometry.map((g) => [g.lat, g.lng]),
        source: resA.source,
        isRoadRoute: resA.source !== 'haversine' && resA.source !== 'haversine_fallback',
        assumptions: {
          averageSpeedKmh: speedKmh,
          liveTraffic: false,
          routingAlgorithm: resA.source,
        },
      }
    }

    let routeB: RouteSegment | null = null
    let hospLoc: LatLng | null = null
    if (row.hosp_lat != null && row.hosp_lng != null) {
      hospLoc = { lat: Number(row.hosp_lat), lng: Number(row.hosp_lng) }
    } else {
      const rec = await recommendHospital({
        pickup,
        emergencyType: row.type,
        severity: row.severity,
      })
      if (rec.recommended?.hospital) {
        hospLoc = {
          lat: rec.recommended.hospital.lat,
          lng: rec.recommended.hospital.lng,
        }
      }
    }

    if (hospLoc) {
      const resB = await safeRoute(pickup, hospLoc)
      routeB = {
        origin: pickup,
        destination: hospLoc,
        distanceKm: resB.distanceKm,
        durationMin: resB.durationMin,
        polyline: resB.geometry.map((g) => [g.lat, g.lng]),
        source: resB.source,
        isRoadRoute: resB.source !== 'haversine' && resB.source !== 'haversine_fallback',
        assumptions: {
          averageSpeedKmh: speedKmh,
          liveTraffic: false,
          routingAlgorithm: resB.source,
        },
      }
    }

    res.json({
      caseId: row.case_code || row.id,
      status: row.status,
      routeA,
      routeB,
      speedKmh,
    })
  } catch (err) {
    next(err)
  }
})
