import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import request from 'supertest'
import { app } from '../src/app'
import { pool } from '../src/db/pool'
import { resetTestDb, closeTestPool, seedUser, seedAmbulance } from './helpers'
import { offerNext } from '../src/modules/dispatch/engine'
import { sweepExpiredAttempts } from '../src/modules/dispatch/scheduler'
import { acceptAttempt } from '../src/modules/dispatch/service'
import * as routerModule from '../src/modules/routing/router'

describe('Phase 5: Dispatch Engine & Concurrency', () => {
  let adminToken: string
  let driver1Token: string
  let driver1Id: string
  let driver2Token: string
  let driver2Id: string

  beforeAll(async () => {
    await resetTestDb()
    const adm = await seedUser({ email: 'admin_disp@aidflow.demo', role: 'admin', name: 'Admin Disp' })
    adminToken = adm.token

    const d1 = await seedUser({ email: 'driver1@aidflow.demo', role: 'driver', name: 'Driver One' })
    driver1Token = d1.token
    driver1Id = d1.id

    const d2 = await seedUser({ email: 'driver2@aidflow.demo', role: 'driver', name: 'Driver Two' })
    driver2Token = d2.token
    driver2Id = d2.id
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await closeTestPool()
  })

  it('10 simultaneous accepts on one attempt results in exactly one 200 and nine 409s', async () => {
    const ambId = await seedAmbulance({
      label: 'AMB-CONC-01',
      lat: 12.9716,
      lng: 77.5946,
      status: 'available',
      driverId: driver1Id,
    })

    // Create case
    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'cardiac',
        reporterName: 'Concurrency Patient',
        reporterPhone: '9888111222',
        pickup: { lat: 12.972, lng: 77.595 },
      })
    const caseId = createRes.body.id

    // Offer to ambulance
    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()
    const attemptId = offer!.attemptId

    // 10 concurrent accept requests
    const acceptPromises = Array.from({ length: 10 }).map(() =>
      request(app)
        .post(`/dispatch/${attemptId}/accept`)
        .set('Authorization', `Bearer ${driver1Token}`)
    )

    const responses = await Promise.all(acceptPromises)
    const successCount = responses.filter((r) => r.status === 200).length
    const conflictCount = responses.filter((r) => r.status === 409).length

    expect(successCount).toBe(1)
    expect(conflictCount).toBe(9)

    // Verify ambulance marked busy and case assigned
    const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
    expect(ambCheck.rows[0].status).toBe('busy')

    const caseCheck = await pool.query('SELECT status, assigned_ambulance_id FROM emergencies WHERE case_code = $1', [caseId])
    expect(caseCheck.rows[0].status).toBe('assigned')
    expect(caseCheck.rows[0].assigned_ambulance_id).toBe(ambId)
  })

  it('Accept after expiry returns 409 CONFLICT', async () => {
    const ambId = await seedAmbulance({
      label: 'AMB-EXPIRY-01',
      lat: 12.95,
      lng: 77.58,
      status: 'available',
      driverId: driver2Id,
    })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'stroke',
        reporterName: 'Expiry Patient',
        reporterPhone: '9888333444',
        pickup: { lat: 12.951, lng: 77.581 },
      })
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()
    const attemptId = offer!.attemptId

    // Force attempt expiry in the DB
    await pool.query(
      "UPDATE dispatch_attempts SET offered_at = now() - INTERVAL '20 seconds', expires_at = now() - INTERVAL '5 seconds' WHERE id = $1",
      [attemptId]
    )

    const res = await request(app)
      .post(`/dispatch/${attemptId}/accept`)
      .set('Authorization', `Bearer ${driver2Token}`)

    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('CONFLICT')
  })

  it('Reject chain walks candidates in ranking order', async () => {
    // Take any leftover available ambulances offline to isolate ranking test
    await pool.query("UPDATE ambulances SET status = 'offline' WHERE status = 'available'")

    // Seed 3 ambulances at increasing distances from pickup
    const d3 = await seedUser({ email: 'driver3@aidflow.demo', role: 'driver', name: 'Driver Three' })
    const d4 = await seedUser({ email: 'driver4@aidflow.demo', role: 'driver', name: 'Driver Four' })
    const d5 = await seedUser({ email: 'driver5@aidflow.demo', role: 'driver', name: 'Driver Five' })

    const ambA = await seedAmbulance({ label: 'AMB-RANK-A', lat: 12.9717, lng: 77.5947, driverId: d3.id }) // closest (~0.1km)
    const ambB = await seedAmbulance({ label: 'AMB-RANK-B', lat: 12.98, lng: 77.60, driverId: d4.id }) // medium (~1.5km)
    const ambC = await seedAmbulance({ label: 'AMB-RANK-C', lat: 13.01, lng: 77.62, driverId: d5.id }) // farthest (~6km)

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'breathing',
        reporterName: 'Walk Patient',
        reporterPhone: '9888555666',
        pickup: { lat: 12.9716, lng: 77.5946 },
      })
    const caseId = createRes.body.id

    // Offer 1 -> should be closest ambA
    const offer1 = await offerNext(caseId)
    expect(offer1!.ambulanceId).toBe(ambA)

    // Reject 1
    await request(app)
      .post(`/dispatch/${offer1!.attemptId}/reject`)
      .set('Authorization', `Bearer ${d3.token}`)
      .send({ reason: 'Flat tire' })

    // Next offer -> should be ambB
    const offer2Res = await pool.query(
      `SELECT * FROM dispatch_attempts WHERE emergency_id = (SELECT id FROM emergencies WHERE case_code = $1) AND outcome = 'pending'`,
      [caseId]
    )
    expect(offer2Res.rows.length).toBe(1)
    expect(offer2Res.rows[0].ambulance_id).toBe(ambB)

    // Reject 2
    await request(app)
      .post(`/dispatch/${offer2Res.rows[0].id}/reject`)
      .set('Authorization', `Bearer ${d4.token}`)

    // Next offer -> should be ambC
    const offer3Res = await pool.query(
      `SELECT * FROM dispatch_attempts WHERE emergency_id = (SELECT id FROM emergencies WHERE case_code = $1) AND outcome = 'pending'`,
      [caseId]
    )
    expect(offer3Res.rows.length).toBe(1)
    expect(offer3Res.rows[0].ambulance_id).toBe(ambC)
  })

  it('Sweeper expires an offer and transitions attempt to timed_out', async () => {
    // Take previous ambulances offline to isolate
    await pool.query("UPDATE ambulances SET status = 'offline' WHERE status = 'available'")

    const d6 = await seedUser({ email: 'driver6@aidflow.demo', role: 'driver', name: 'Driver Six' })
    const amb = await seedAmbulance({ label: 'AMB-SWEEP-01', lat: 12.93, lng: 77.61, driverId: d6.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'poisoning',
        reporterName: 'Sweeper Patient',
        reporterPhone: '9888777888',
        pickup: { lat: 12.931, lng: 77.611 },
      })
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()

    // Manually expire in DB
    await pool.query(
      "UPDATE dispatch_attempts SET offered_at = now() - INTERVAL '20 seconds', expires_at = now() - INTERVAL '2 seconds' WHERE id = $1",
      [offer!.attemptId]
    )

    // Trigger sweeper directly
    const swept = await sweepExpiredAttempts()
    expect(swept).toBeGreaterThanOrEqual(1)

    const checkRes = await pool.query('SELECT outcome FROM dispatch_attempts WHERE id = $1', [offer!.attemptId])
    expect(checkRes.rows[0].outcome).toBe('timed_out')
  })

  it('Manual assign during pending offer overrides the offer and cancels it', async () => {
    const d7 = await seedUser({ email: 'driver7@aidflow.demo', role: 'driver', name: 'Driver Seven' })
    const ambOffered = await seedAmbulance({ label: 'AMB-OFFERED', lat: 12.94, lng: 77.58, driverId: d7.id })
    const ambOverride = await seedAmbulance({ label: 'AMB-OVERRIDE', lat: 12.942, lng: 77.582 })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'fracture',
        reporterName: 'Override Patient',
        reporterPhone: '9888999000',
        pickup: { lat: 12.941, lng: 77.581 },
      })
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()

    // Admin manually assigns ambOverride
    const assignRes = await request(app)
      .post(`/emergencies/${caseId}/assign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ambulanceId: ambOverride })

    expect(assignRes.status).toBe(200)
    expect(assignRes.body.status).toBe('assigned')
    expect(assignRes.body.ambulance.id).toBe(ambOverride)

    // The previously pending attempt should now be rejected (overridden)
    const oldAttempt = await pool.query('SELECT outcome FROM dispatch_attempts WHERE id = $1', [offer!.attemptId])
    expect(oldAttempt.rows[0].outcome).toBe('rejected')
  })

  it('Concurrency: Accept vs. Cancellation race enforces mutual exclusion without deadlock', async () => {
    const d8 = await seedUser({ email: 'driver8@aidflow.demo', role: 'driver', name: 'Driver Eight' })
    const ambId = await seedAmbulance({ label: 'AMB-RACE-01', lat: 12.93, lng: 77.57, driverId: d8.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'cardiac',
        reporterName: 'Cancel Race Patient',
        reporterPhone: '9888123456',
        pickup: { lat: 12.931, lng: 77.571 },
      })
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()
    const attemptId = offer!.attemptId

    // Concurrent accept and cancel calls
    const [acceptRes, cancelRes] = await Promise.all([
      request(app)
        .post(`/dispatch/${attemptId}/accept`)
        .set('Authorization', `Bearer ${d8.token}`),
      request(app)
        .post(`/emergencies/${caseId}/cancel`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Patient cancelled while offer pending' }),
    ])

    // Both calls must complete cleanly without 500 or deadlock
    expect(cancelRes.status).toBe(200)
    if (acceptRes.status === 200) {
      // Accept committed first; Cancel subsequently set status to cancelled and released ambulance
      const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
      expect(ambCheck.rows[0].status).toBe('available')
      const caseCheck = await pool.query('SELECT status FROM emergencies WHERE case_code = $1', [caseId])
      expect(caseCheck.rows[0].status).toBe('cancelled')
    } else {
      expect(acceptRes.status).toBe(409)
      const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
      expect(ambCheck.rows[0].status).toBe('available')
      const caseCheck = await pool.query('SELECT status FROM emergencies WHERE case_code = $1', [caseId])
      expect(caseCheck.rows[0].status).toBe('cancelled')
    }
  })

  it('Concurrency: Accept vs. Rejection on same offer results in exactly one winner and one 409', async () => {
    // Isolate from ambulances left available by earlier tests so this test's own ambulance gets the offer.
    await pool.query("UPDATE ambulances SET status = 'offline' WHERE status = 'available'")
    const d9 = await seedUser({ email: 'driver9@aidflow.demo', role: 'driver', name: 'Driver Nine' })
    const ambId = await seedAmbulance({ label: 'AMB-RACE-02', lat: 12.92, lng: 77.56, driverId: d9.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'stroke',
        reporterName: 'Reject Race Patient',
        reporterPhone: '9888654321',
        pickup: { lat: 12.921, lng: 77.561 },
      })
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()
    const attemptId = offer!.attemptId

    // Simultaneous accept and reject on the same pending attempt
    const [acceptRes, rejectRes] = await Promise.all([
      request(app)
        .post(`/dispatch/${attemptId}/accept`)
        .set('Authorization', `Bearer ${d9.token}`),
      request(app)
        .post(`/dispatch/${attemptId}/reject`)
        .set('Authorization', `Bearer ${d9.token}`)
        .send({ reason: 'Traffic collision on bridge' }),
    ])

    const statuses = [acceptRes.status, rejectRes.status]
    expect(statuses).toContain(200)
    expect(statuses).toContain(409)

    if (acceptRes.status === 200) {
      expect(rejectRes.status).toBe(409)
      const attemptCheck = await pool.query('SELECT outcome FROM dispatch_attempts WHERE id = $1', [attemptId])
      expect(attemptCheck.rows[0].outcome).toBe('accepted')
      const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
      expect(ambCheck.rows[0].status).toBe('busy')
    } else {
      expect(acceptRes.status).toBe(409)
      expect(rejectRes.status).toBe(200)
      const attemptCheck = await pool.query('SELECT outcome FROM dispatch_attempts WHERE id = $1', [attemptId])
      expect(attemptCheck.rows[0].outcome).toBe('rejected')
      const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
      expect(ambCheck.rows[0].status).toBe('available')
    }
  })

  it('Concurrency: Accept vs. Timeout sweeper race avoids split-brain', async () => {
    const d10 = await seedUser({ email: 'driver10@aidflow.demo', role: 'driver', name: 'Driver Ten' })
    const ambId = await seedAmbulance({ label: 'AMB-RACE-03', lat: 12.91, lng: 77.55, driverId: d10.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'trauma',
        reporterName: 'Sweeper Race Patient',
        reporterPhone: '9888777888',
        pickup: { lat: 12.911, lng: 77.551 },
      })
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()
    const attemptId = offer!.attemptId

    // Backdate expires_at to 1ms in the past to make it eligible for sweeper
    await pool.query("UPDATE dispatch_attempts SET expires_at = now() - interval '1 millisecond' WHERE id = $1", [attemptId])

    // Fire accept and sweeper concurrently
    const [acceptRes, sweptCount] = await Promise.all([
      request(app)
        .post(`/dispatch/${attemptId}/accept`)
        .set('Authorization', `Bearer ${d10.token}`),
      sweepExpiredAttempts(),
    ])

    // If accept executed first, status is 200, attempt is accepted, ambulance is busy.
    // If sweeper executed first, accept is 409, attempt is timed_out, ambulance is available.
    if (acceptRes.status === 200) {
      const attemptCheck = await pool.query('SELECT outcome FROM dispatch_attempts WHERE id = $1', [attemptId])
      expect(attemptCheck.rows[0].outcome).toBe('accepted')
      const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
      expect(ambCheck.rows[0].status).toBe('busy')
    } else {
      expect(acceptRes.status).toBe(409)
      const attemptCheck = await pool.query('SELECT outcome FROM dispatch_attempts WHERE id = $1', [attemptId])
      expect(attemptCheck.rows[0].outcome).toBe('timed_out')
      const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
      expect(ambCheck.rows[0].status).toBe('available')
    }
  })

  it('Fractional ETA (16.6 min) rounds to 17 in emergencies.eta_minutes while preserving precise decimals in route_polyline', async () => {
    await pool.query("UPDATE ambulances SET status = 'offline' WHERE status = 'available'")
    const hospCount = await pool.query('SELECT COUNT(*)::int AS cnt FROM hospitals')
    if (hospCount.rows[0].cnt === 0) {
      await pool.query(
        `INSERT INTO hospitals (name, lat, lng, is_operational, capacity_status, beds, icu_beds, specialties, last_updated)
         VALUES ('Test General Hospital', 12.96, 77.60, TRUE, 'available', 20, 5, ARRAY['general','cardiology','trauma','neurology'], now())`
      )
    }

    const driver = await seedUser({ email: 'driver_frac@aidflow.demo', role: 'driver', name: 'Driver Fractional' })
    const ambLat = 12.905
    const ambLng = 77.545
    const ambId = await seedAmbulance({ label: 'AMB-FRAC-01', lat: ambLat, lng: ambLng, driverId: driver.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'cardiac',
        reporterName: 'Fractional ETA Patient',
        reporterPhone: '9888000111',
        pickup: { lat: 12.915, lng: 77.555 },
      })
    expect(createRes.status).toBe(201)
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()
    expect(offer!.ambulanceId).toBe(ambId)

    vi.spyOn(routerModule, 'getRoutingProvider').mockReturnValue({
      name: 'mock-fractional',
      async route(from, to) {
        const isRouteA = Math.abs(from.lat - ambLat) < 1e-5 && Math.abs(from.lng - ambLng) < 1e-5
        return {
          distanceKm: isRouteA ? 8.3 : 6.2,
          durationMin: isRouteA ? 16.6 : 12.4,
          geometry: [from, to],
          source: 'graph',
        }
      },
    })

    const acceptedCase = await acceptAttempt(offer!.attemptId, driver.id)
    expect(acceptedCase.status).toBe('assigned')
    expect(acceptedCase.etaMinutes).toBe(17)
    expect(acceptedCase.routeA?.durationMin).toBe(16.6)
    expect(acceptedCase.routeB?.durationMin).toBe(12.4)

    const dbRes = await pool.query(
      'SELECT eta_minutes, route_polyline FROM emergencies WHERE case_code = $1',
      [caseId]
    )
    expect(dbRes.rows[0].eta_minutes).toBe(17)
    expect(dbRes.rows[0].route_polyline.routeA.durationMin).toBe(16.6)
    expect(dbRes.rows[0].route_polyline.routeB.durationMin).toBe(12.4)
  })

  it('Zero-minute ETA (0) is persisted as 0 without forcing a 1-minute minimum', async () => {
    await pool.query("UPDATE ambulances SET status = 'offline' WHERE status = 'available'")

    const driver = await seedUser({ email: 'driver_zero@aidflow.demo', role: 'driver', name: 'Driver Zero' })
    const ambLat = 12.925
    const ambLng = 77.565
    await seedAmbulance({ label: 'AMB-ZERO-01', lat: ambLat, lng: ambLng, driverId: driver.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'trauma',
        reporterName: 'Zero ETA Patient',
        reporterPhone: '9888000222',
        pickup: { lat: 12.925, lng: 77.565 },
      })
    expect(createRes.status).toBe(201)
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()

    vi.spyOn(routerModule, 'getRoutingProvider').mockReturnValue({
      name: 'mock-zero',
      async route(from, to) {
        const isRouteA = Math.abs(to.lat - 12.925) < 1e-5 && Math.abs(to.lng - 77.565) < 1e-5
        return {
          distanceKm: isRouteA ? 0 : 4.5,
          durationMin: isRouteA ? 0 : 9.2,
          geometry: [from, to],
          source: 'graph',
        }
      },
    })

    const acceptedCase = await acceptAttempt(offer!.attemptId, driver.id)
    expect(acceptedCase.status).toBe('assigned')
    expect(acceptedCase.etaMinutes).toBe(0)
    expect(acceptedCase.routeA?.durationMin).toBe(0)
    expect(acceptedCase.routeB?.durationMin).toBe(9.2)

    const dbRes = await pool.query(
      'SELECT eta_minutes, route_polyline FROM emergencies WHERE case_code = $1',
      [caseId]
    )
    expect(dbRes.rows[0].eta_minutes).toBe(0)
    expect(dbRes.rows[0].route_polyline.routeA.durationMin).toBe(0)
    expect(dbRes.rows[0].route_polyline.routeB.durationMin).toBe(9.2)
  })

  it('Existing integer ETA behaviour remains correct', async () => {
    await pool.query("UPDATE ambulances SET status = 'offline' WHERE status = 'available'")

    const driver = await seedUser({ email: 'driver_int@aidflow.demo', role: 'driver', name: 'Driver Integer' })
    const ambLat = 12.935
    const ambLng = 77.575
    await seedAmbulance({ label: 'AMB-INT-01', lat: ambLat, lng: ambLng, driverId: driver.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'stroke',
        reporterName: 'Integer ETA Patient',
        reporterPhone: '9888000333',
        pickup: { lat: 12.945, lng: 77.585 },
      })
    expect(createRes.status).toBe(201)
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()

    vi.spyOn(routerModule, 'getRoutingProvider').mockReturnValue({
      name: 'mock-integer',
      async route(from, to) {
        const isRouteA = Math.abs(from.lat - ambLat) < 1e-5 && Math.abs(from.lng - ambLng) < 1e-5
        return {
          distanceKm: isRouteA ? 5 : 7,
          durationMin: isRouteA ? 10 : 14,
          geometry: [from, to],
          source: 'graph',
        }
      },
    })

    const acceptedCase = await acceptAttempt(offer!.attemptId, driver.id)
    expect(acceptedCase.status).toBe('assigned')
    expect(acceptedCase.etaMinutes).toBe(10)
    expect(acceptedCase.routeA?.durationMin).toBe(10)
    expect(acceptedCase.routeB?.durationMin).toBe(14)

    const dbRes = await pool.query(
      'SELECT eta_minutes, route_polyline FROM emergencies WHERE case_code = $1',
      [caseId]
    )
    expect(dbRes.rows[0].eta_minutes).toBe(10)
    expect(dbRes.rows[0].route_polyline.routeA.durationMin).toBe(10)
    expect(dbRes.rows[0].route_polyline.routeB.durationMin).toBe(14)
  })

  it('Rejects invalid ETAs (NaN, Infinity, negative) safely without corrupting the transaction', async () => {
    await pool.query("UPDATE ambulances SET status = 'offline' WHERE status = 'available'")

    const driver = await seedUser({ email: 'driver_invalid@aidflow.demo', role: 'driver', name: 'Driver Invalid' })
    const ambLat = 12.945
    const ambLng = 77.585
    const ambId = await seedAmbulance({ label: 'AMB-INV-01', lat: ambLat, lng: ambLng, driverId: driver.id })

    const createRes = await request(app)
      .post('/emergencies')
      .send({
        type: 'cardiac',
        reporterName: 'Invalid ETA Patient',
        reporterPhone: '9888000444',
        pickup: { lat: 12.955, lng: 77.595 },
      })
    expect(createRes.status).toBe(201)
    const caseId = createRes.body.id

    const offer = await offerNext(caseId)
    expect(offer).not.toBeNull()

    for (const invalidDuration of [Number.NaN, Number.POSITIVE_INFINITY, -2.5]) {
      vi.spyOn(routerModule, 'getRoutingProvider').mockReturnValue({
        name: 'mock-invalid',
        async route(from, to) {
          const isRouteA = Math.abs(from.lat - ambLat) < 1e-5 && Math.abs(from.lng - ambLng) < 1e-5
          return {
            distanceKm: 5,
            durationMin: isRouteA ? invalidDuration : 11.2,
            geometry: [from, to],
            source: 'graph',
          }
        },
      })

      await expect(acceptAttempt(offer!.attemptId, driver.id)).rejects.toThrow(/Invalid route ETA/)
      vi.restoreAllMocks()

      const attemptCheck = await pool.query('SELECT outcome FROM dispatch_attempts WHERE id = $1', [offer!.attemptId])
      expect(attemptCheck.rows[0].outcome).toBe('pending')

      const ambCheck = await pool.query('SELECT status FROM ambulances WHERE id = $1', [ambId])
      expect(ambCheck.rows[0].status).toBe('available')

      const caseCheck = await pool.query('SELECT status, eta_minutes FROM emergencies WHERE case_code = $1', [caseId])
      expect(caseCheck.rows[0].status).toBe('offered')
      expect(caseCheck.rows[0].eta_minutes).toBeNull()
    }
  })
})
