import { Router } from 'express'
import { z } from 'zod'
import { validate } from '../../middleware/validate'
import { getRoutingProvider } from './router'
import { HaversineProvider } from './providers/haversine'
import { recommendHospital } from './recommend'
import { pool } from '../../db/pool'
import { env } from '../../config/env'
import { notFound, badRequest } from '../../utils/errors'
import { logger } from '../../utils/logger'
import type { LatLng, RouteResult } from './types'
import type { EmergencyTypeId, RouteSegment, Severity } from '../../types/contract'

export const routingRouter = Router()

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

async function safeRoute(from: LatLng, to: LatLng): Promise<RouteResult> {
  const provider = getRoutingProvider()
  try {
    return await provider.route(from, to)
  } catch (err) {
    logger.warn({ err, from, to }, 'Routing provider error; using haversine fallback')
    const fallback = new HaversineProvider(true)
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
    const result = await getRoutingProvider().route(from, to)
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// Calculate both Route A (Ambulance -> Pickup) and Route B (Pickup -> Hospital)
routingRouter.post('/routing/calculate-routes', validate({ body: calculateRoutesSchema }), async (req, res, next) => {
  try {
    const { pickup, ambulanceLoc, hospitalLoc, emergencyType, severity } = req.body
    const speedKmh = env.ROUTING_SPEED_KMH || 30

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
    const speedKmh = env.ROUTING_SPEED_KMH || 30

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
