import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { pool } from '../src/db/pool'
import { resetTestDb, closeTestPool, seedAmbulance, testPool } from './helpers'
import { downsample, refreshIdleFleet, isAutopilotEnabled } from '../src/modules/simulation/autopilot'
import { offerNext, onDispatchOffered, type DispatchOffer } from '../src/modules/dispatch/engine'

describe('Demo driver autopilot', () => {
  beforeAll(async () => {
    await resetTestDb()
  })

  afterAll(async () => {
    await closeTestPool()
    await pool.end()
  })

  it('never runs during tests', () => {
    expect(isAutopilotEnabled()).toBe(false)
  })

  describe('downsample', () => {
    const line = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: 12.9 + i * 0.001, lng: 77.6 }))

    it('thins long routes to the maximum and keeps both endpoints', () => {
      const out = downsample(line(500), 30)
      expect(out).toHaveLength(30)
      expect(out[0]).toEqual({ lat: 12.9, lng: 77.6 })
      expect(out[29].lat).toBeCloseTo(12.9 + 499 * 0.001, 9)
    })

    it('interpolates very short routes so a leg is not instant', () => {
      const out = downsample(line(2), 30)
      expect(out.length).toBeGreaterThanOrEqual(12)
      expect(out[0].lat).toBeCloseTo(12.9, 9)
      expect(out[out.length - 1].lat).toBeCloseTo(12.901, 9)
    })

    it('handles a zero-length route', () => {
      const out = downsample([{ lat: 1, lng: 2 }], 30)
      expect(out.length).toBeGreaterThanOrEqual(12)
      expect(out.every((p) => p.lat === 1 && p.lng === 2)).toBe(true)
    })
  })

  it('refreshes stale GPS of idle simulated ambulances so they stay dispatchable', async () => {
    const id = await seedAmbulance({ lat: 12.97, lng: 77.59 })
    const busy = await seedAmbulance({ lat: 12.97, lng: 77.59, status: 'busy' })
    await testPool.query(`UPDATE ambulances SET last_location_at = now() - INTERVAL '1 day' WHERE id = ANY($1)`, [[id, busy]])

    await refreshIdleFleet()

    const { rows } = await testPool.query(
      `SELECT id, last_location_at > now() - INTERVAL '10 seconds' AS fresh FROM ambulances WHERE id = ANY($1)`,
      [[id, busy]],
    )
    const fresh = Object.fromEntries(rows.map((r) => [r.id, r.fresh]))
    expect(fresh[id]).toBe(true)
    expect(fresh[busy]).toBe(false)
  })

  it('notifies offer listeners after a dispatch offer is committed', async () => {
    await seedAmbulance({ lat: 12.9716, lng: 77.5946 })
    const emg = await testPool.query(
      `INSERT INTO emergencies (type, severity, source, pickup_lat, pickup_lng, reporter_name, reporter_phone, is_demo)
       VALUES ('accident', 'high', 'web', 12.972, 77.595, 'Test', '9000000000', TRUE) RETURNING case_code`,
    )
    const seen: DispatchOffer[] = []
    const off = onDispatchOffered((offer) => seen.push(offer))
    try {
      const offer = await offerNext(emg.rows[0].case_code)
      expect(offer).not.toBeNull()
      expect(seen).toHaveLength(1)
      expect(seen[0].caseCode).toBe(emg.rows[0].case_code)
    } finally {
      off()
    }
  })
})
