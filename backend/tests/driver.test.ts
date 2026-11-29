import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import { app } from '../src/app'
import { pool } from '../src/db/pool'
import { resetTestDb, closeTestPool, seedUser, seedAmbulance } from './helpers'
import { updateLocation } from '../src/modules/ambulances/ambulances.service'
import { refreshIdleFleet } from '../src/modules/simulation/autopilot'
import { getRequiredAccountPassword } from '../src/db/seed'

describe('Stage 2: Driver Portal, GPS Telemetry Provenance, and Dispatch Reliability', () => {
  let adminToken: string
  let driver1Token: string
  let driver1Id: string
  let driver2Token: string
  let driver2Id: string
  let patientToken: string
  let amb1Id: string
  let amb2Id: string

  beforeAll(async () => {
    await resetTestDb()

    const admin = await seedUser({ email: 'admin_test@aidflow.demo', role: 'admin', name: 'Test Admin' })
    adminToken = admin.token

    const d1 = await seedUser({ email: 'driver1_test@aidflow.demo', role: 'driver', name: 'Driver One' })
    driver1Token = d1.token
    driver1Id = d1.id

    const d2 = await seedUser({ email: 'driver2_test@aidflow.demo', role: 'driver', name: 'Driver Two' })
    driver2Token = d2.token
    driver2Id = d2.id

    const p = await seedUser({ email: 'patient_test@aidflow.demo', role: 'patient', name: 'Patient Test' })
    patientToken = p.token

    amb1Id = await seedAmbulance({
      label: 'AMB-TEST-01',
      vehicleNumber: 'KA-01-T-1001',
      lat: 12.9716,
      lng: 77.5946,
      status: 'available',
      driverId: driver1Id,
    })

    amb2Id = await seedAmbulance({
      label: 'AMB-TEST-02',
      vehicleNumber: 'KA-01-T-1002',
      lat: 12.9352,
      lng: 77.6245,
      status: 'available',
      driverId: driver2Id,
    })
  })

  afterAll(async () => {
    await closeTestPool()
  })

  describe('1. Authenticated Driver GPS Heartbeat', () => {
    it('Rejects unauthenticated heartbeat (401)', async () => {
      const res = await request(app)
        .post('/driver/heartbeat')
        .send({ lat: 12.9716, lng: 77.5946 })

      expect(res.status).toBe(401)
    })

    it('Rejects non-driver/non-admin user role (403)', async () => {
      const res = await request(app)
        .post('/driver/heartbeat')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ lat: 12.9716, lng: 77.5946 })

      expect(res.status).toBe(403)
    })

    it('Rejects coordinates outside Bengaluru service area (400)', async () => {
      // Out of bounds lat (Delhi latitude ~28.6)
      const res1 = await request(app)
        .post('/driver/heartbeat')
        .set('Authorization', `Bearer ${driver1Token}`)
        .send({ lat: 28.6139, lng: 77.2090 })

      expect(res1.status).toBe(400)
      expect(res1.body.error.details[0].message).toContain('Bengaluru service area')

      // Out of bounds lng (Mumbai longitude ~72.8)
      const res2 = await request(app)
        .post('/driver/heartbeat')
        .set('Authorization', `Bearer ${driver1Token}`)
        .send({ lat: 12.9716, lng: 72.8777 })

      expect(res2.status).toBe(400)
      expect(res2.body.error.details[0].message).toContain('Bengaluru service area')
    })

    it('Rejects if driver attempts to update another driver ambulance (403)', async () => {
      const res = await request(app)
        .post('/driver/heartbeat')
        .set('Authorization', `Bearer ${driver1Token}`)
        .send({
          lat: 12.9716,
          lng: 77.5946,
          ambulanceId: amb2Id, // amb2 belongs to driver2
        })

      expect(res.status).toBe(403)
    })

    it('Accepts valid Bengaluru coordinates and records driver_portal_gps provenance', async () => {
      const res = await request(app)
        .post('/driver/heartbeat')
        .set('Authorization', `Bearer ${driver1Token}`)
        .send({
          lat: 12.9750,
          lng: 77.6000,
          heading: 90,
          speedKmh: 35,
        })

      expect(res.status).toBe(200)
      expect(res.body.success).toBe(true)
      expect(res.body.ambulance.id).toBe(amb1Id)
      expect(res.body.ambulance.lat).toBe(12.9750)
      expect(res.body.ambulance.lng).toBe(77.6000)
      expect(res.body.ambulance.telemetrySource).toBe('driver_portal_gps')
      expect(res.body.ambulance.lastLocationAt).toBeDefined()

      // Verify directly in DB
      const dbRow = await pool.query('SELECT telemetry_source, last_location_at, last_location_seq FROM ambulances WHERE id = $1', [amb1Id])
      expect(dbRow.rows[0].telemetry_source).toBe('driver_portal_gps')
      expect(Number(dbRow.rows[0].last_location_seq)).toBeGreaterThan(0)
    })
  })

  describe('2. Telemetry Isolation & Simulation Protection', () => {
    it('Prevents simulation from overwriting fresh driver_portal_gps telemetry', async () => {
      // amb1 was just updated with driver_portal_gps
      const result = await updateLocation({
        ambulanceId: amb1Id,
        lat: 12.9800,
        lng: 77.6100,
        timestamp: new Date(Date.now() + 1000),
        simulated: true,
      })

      expect(result.applied).toBe(false)
      expect(result.reason).toBe('driver_portal_gps_active')

      // Verify that coordinates in DB were NOT overwritten by simulation
      const dbRow = await pool.query('SELECT lat, lng, telemetry_source FROM ambulances WHERE id = $1', [amb1Id])
      expect(dbRow.rows[0].lat).toBe(12.9750)
      expect(dbRow.rows[0].lng).toBe(77.6000)
      expect(dbRow.rows[0].telemetry_source).toBe('driver_portal_gps')
    })

    it('refreshIdleFleet does not overwrite driver_portal_gps ambulances', async () => {
      // Record initial timestamp
      const before = await pool.query('SELECT last_location_at FROM ambulances WHERE id = $1', [amb1Id])
      const initialTime = before.rows[0].last_location_at

      // Run idle fleet refresh
      await refreshIdleFleet()

      const after = await pool.query('SELECT last_location_at, telemetry_source FROM ambulances WHERE id = $1', [amb1Id])
      expect(after.rows[0].last_location_at.getTime()).toBe(initialTime.getTime())
      expect(after.rows[0].telemetry_source).toBe('driver_portal_gps')
    })
  })

  describe('3. Independent Per-Account Credentials & Seed Safety', () => {
    it('Requires independent password per demo account and throws when missing', () => {
      expect(() => {
        getRequiredAccountPassword('unknown@aidflow.demo')
      }).toThrow('No demo environment credential variable mapped')
    })

    it('Maps and resolves configured environment variables without HMAC/JWT fallbacks', () => {
      process.env.DEMO_ADMIN_PASSWORD = 'AdminCustomPass123!'
      const pass = getRequiredAccountPassword('admin@aidflow.demo')
      expect(pass).toBe('AdminCustomPass123!')
      delete process.env.DEMO_ADMIN_PASSWORD
    })
  })

  describe('4. Driver Status Progression and Outer Join Lock Safety', () => {
    it('Driver can fetch requests and update case status without 0A000 outer join lock error', async () => {
      // Create a test emergency case assigned to amb1
      const emgRes = await pool.query(
        `INSERT INTO emergencies (case_code, pickup_lat, pickup_lng, type, severity, status, assigned_ambulance_id, reporter_name, reporter_phone)
         VALUES ('EMG-DRV-001', 12.9716, 77.5946, 'cardiac', 'critical', 'assigned', $1, 'Test Reporter', '9999999999')
         RETURNING id, case_code`,
        [amb1Id]
      )
      const emgId = emgRes.rows[0].id
      const caseCode = emgRes.rows[0].case_code

      // Test GET /driver/requests
      const reqRes = await request(app)
        .get('/driver/requests')
        .set('Authorization', `Bearer ${driver1Token}`)

      expect(reqRes.status).toBe(200)
      expect(reqRes.body.ambulance.id).toBe(amb1Id)
      expect(reqRes.body.activeCase).toBeDefined()
      expect(reqRes.body.activeCase.caseCode).toBe(caseCode)

      // Test PATCH /driver/cases/:id/status (tests FOR UPDATE OF e fix)
      const patchRes = await request(app)
        .patch(`/driver/cases/${caseCode}/status`)
        .set('Authorization', `Bearer ${driver1Token}`)
        .send({
          status: 'en_route',
          note: 'Driver en route to patient',
        })

      expect(patchRes.status).toBe(200)
      expect(patchRes.body.status).toBe('en_route')

      // Verify another driver cannot update this case
      const forbiddenRes = await request(app)
        .patch(`/driver/cases/${caseCode}/status`)
        .set('Authorization', `Bearer ${driver2Token}`)
        .send({
          status: 'reached_patient',
        })

      expect(forbiddenRes.status).toBe(403)
    })
  })
})
