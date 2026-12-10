import { Router } from 'express'
import { pool } from '../../db/pool'
import { requireAuth, optionalAuth } from '../../middleware/auth'
import { notFound, forbidden } from '../../utils/errors'
import { emitToRoom } from '../../realtime/events'

export const alertsRouter = Router()



// POST /pre-alerts: called by the Control Room when its dispatch workflow assigns
// an ambulance. The alert is persisted before the real-time event is emitted.
alertsRouter.post('/pre-alerts', optionalAuth, async (req, res, next) => {
  try {
    const body = req.body || {}
    const caseCode = String(body.caseCode || '').trim()
    const hospitalName = String(body.hospitalName || '').trim()
    if (!caseCode || !hospitalName) {
      res.status(400).json({ error: { message: 'caseCode and hospitalName are required.' } })
      return
    }
    const caseRes = await pool.query(
      'SELECT id, case_code FROM emergencies WHERE case_code = $1 LIMIT 1', [caseCode]
    )
    if (!caseRes.rows.length) {
      res.status(404).json({ error: { message: `Emergency ${caseCode} was not found.` } })
      return
    }
    const emergency = caseRes.rows[0]
    const hospitalRes = await pool.query(
      'SELECT id, name, address, phone FROM hospitals WHERE lower(name) = lower($1) LIMIT 1', [hospitalName]
    )
    const hospital = hospitalRes.rows[0] || null
    if (hospital?.id) {
      await pool.query('UPDATE emergencies SET hospital_id = $1, updated_at = now() WHERE id = $2', [hospital.id, emergency.id])
    }
    const metadata = {
      kind: 'pre_alert',
      caseCode,
      emergencyType: body.emergencyType || 'other',
      severity: body.severity || 'medium',
      patientName: body.patientName || null,
      patientPhone: body.patientPhone || null,
      description: body.description || null,
      pickupAddress: body.pickupAddress || null,
      pickupLat: Number(body.pickupLat) || 0,
      pickupLng: Number(body.pickupLng) || 0,
      ambulanceLabel: body.ambulanceLabel || 'Assigned ambulance',
      ambulanceVehicleNumber: body.ambulanceVehicleNumber || null,
      hospitalName: hospital?.name || hospitalName,
      hospitalAddress: hospital?.address || body.hospitalAddress || null,
      hospitalPhone: hospital?.phone || body.hospitalPhone || null,
      etaMinutes: Math.max(0, Number(body.etaMinutes) || 0),
    }
    const alertRes = await pool.query(
      `INSERT INTO alerts (type, message, emergency_id, target_role, hospital_id, metadata)
       VALUES ('hospital', $1, $2, 'hospital', $3, $4::jsonb)
       ON CONFLICT (emergency_id) WHERE type = 'hospital' AND metadata->>'kind' = 'pre_alert'
       DO UPDATE SET message = EXCLUDED.message, hospital_id = COALESCE(EXCLUDED.hospital_id, alerts.hospital_id), metadata = EXCLUDED.metadata, acknowledged = FALSE, created_at = now()
       RETURNING id, acknowledged, created_at`,
      [`Incoming emergency ${caseCode}: ${metadata.emergencyType} (${metadata.severity}). ${metadata.ambulanceLabel} dispatched; ETA ${metadata.etaMinutes || 'unknown'} min.`, emergency.id, hospital?.id || null, JSON.stringify(metadata)]
    )
    const alert = alertRes.rows[0]
    const payload = {
      id: alert.id,
      type: 'hospital' as const,
      message: `Hospital pre-alert sent for case ${caseCode}`,
      emergencyId: caseCode,
      targetRole: 'hospital' as const,
      hospitalId: hospital?.id || null,
      createdAt: new Date(alert.created_at).toISOString(),
    }
    emitToRoom('role:admin', 'alert:new', payload)
    if (hospital?.id) {
      emitToRoom(`hospital:${hospital.id}`, 'alert:new', payload)
      emitToRoom(`hospital:${hospital.id}`, 'hospital:incoming', {
        hospitalId: hospital.id,
        caseId: caseCode,
        ambulanceId: String(body.ambulanceId || 'demo-ambulance'),
        etaMinutes: metadata.etaMinutes,
        emergencyType: String(metadata.emergencyType),
        severity: String(metadata.severity),
      })
    }
    res.status(201).json({ id: alert.id, acknowledged: alert.acknowledged, createdAt: alert.created_at, hospitalId: hospital?.id || null })
  } catch (err) { next(err) }
})

// GET /pre-alerts: durable hospital notifications for the Control Room register.
// Unauthenticated access is retained for the local academic demo; authenticated
// hospital accounts only receive alerts addressed to their own hospital.
alertsRouter.get('/pre-alerts', optionalAuth, async (req, res, next) => {
  try {
    const user = req.user
    const values: unknown[] = []
    let hospitalFilter = ''
    if (user?.role === 'hospital') {
      values.push(user.hospitalId)
      hospitalFilter = 'AND al.hospital_id = $1'
    }
    const { rows } = await pool.query(
      `SELECT al.id, al.hospital_id, al.acknowledged, al.created_at, al.metadata,
              e.case_code
       FROM alerts al
       JOIN emergencies e ON e.id = al.emergency_id
       WHERE al.type = 'hospital' AND al.metadata->>'kind' = 'pre_alert' ${hospitalFilter}
       ORDER BY al.created_at DESC LIMIT 200`, values
    )
    res.json(rows.map((r) => ({
      id: r.id,
      hospitalId: r.hospital_id,
      acknowledged: r.acknowledged,
      createdAt: r.created_at,
      caseCode: r.metadata?.caseCode || r.case_code,
      emergencyType: r.metadata?.emergencyType || 'other',
      severity: r.metadata?.severity || 'medium',
      patientName: r.metadata?.patientName || null,
      patientPhone: r.metadata?.patientPhone || null,
      description: r.metadata?.description || null,
      pickupAddress: r.metadata?.pickupAddress || null,
      pickupLat: Number(r.metadata?.pickupLat || 0),
      pickupLng: Number(r.metadata?.pickupLng || 0),
      ambulanceLabel: r.metadata?.ambulanceLabel || 'Ambulance',
      ambulanceVehicleNumber: r.metadata?.ambulanceVehicleNumber || null,
      hospitalName: r.metadata?.hospitalName || 'Selected hospital',
      hospitalAddress: r.metadata?.hospitalAddress || null,
      hospitalPhone: r.metadata?.hospitalPhone || null,
      etaMinutes: Number(r.metadata?.etaMinutes || 0),
    })))
  } catch (err) { next(err) }
})

// GET /alerts: list alerts scoped to role/hospital
alertsRouter.get('/alerts', requireAuth, async (req, res, next) => {
  try {
    const user = req.user!
    let query = 'SELECT * FROM alerts ORDER BY created_at DESC LIMIT 100'
    let values: any[] = []

    if (user.role === 'hospital') {
      query = `SELECT * FROM alerts
               WHERE hospital_id = $1 OR target_role = 'hospital'
               ORDER BY created_at DESC LIMIT 100`
      values = [user.hospitalId]
    } else if (user.role !== 'admin') {
      query = `SELECT * FROM alerts WHERE target_role = $1 ORDER BY created_at DESC LIMIT 100`
      values = [user.role]
    }

    const { rows } = await pool.query(query, values)
    res.json(
      rows.map((r) => ({
        id: r.id,
        type: r.type,
        message: r.message,
        emergencyId: r.emergency_id,
        targetRole: r.target_role,
        hospitalId: r.hospital_id,
        acknowledged: r.acknowledged,
        createdAt: r.created_at,
      }))
    )
  } catch (err) {
    next(err)
  }
})

// PATCH /alerts/:id/acknowledge
alertsRouter.patch('/alerts/:id/acknowledge', optionalAuth, async (req, res, next) => {
  try {
    const user = req.user
    const alertRes = await pool.query('SELECT * FROM alerts WHERE id = $1', [req.params.id])
    if (alertRes.rows.length === 0) {
      throw notFound('Alert')
    }

    const alert = alertRes.rows[0]
    if (user?.role === 'hospital' && alert.hospital_id && alert.hospital_id !== user.hospitalId) {
      throw forbidden('You can only acknowledge alerts for your assigned hospital.')
    }

    const updateRes = await pool.query(
      'UPDATE alerts SET acknowledged = TRUE WHERE id = $1 RETURNING *',
      [req.params.id]
    )

    const r = updateRes.rows[0]

    // If this is a hospital pre-alert, advance the linked emergency case to heading_to_hospital in real time
    if (r.type === 'hospital' && r.emergency_id) {
      try {
        const emgRes = await pool.query(
          'SELECT id, case_code, status FROM emergencies WHERE id = $1',
          [r.emergency_id]
        )
        const emg = emgRes.rows[0]
        if (emg && ['assigned', 'en_route', 'reached_patient'].includes(emg.status)) {
          await pool.query(
            `UPDATE emergencies SET status = 'heading_to_hospital', updated_at = now() WHERE id = $1`,
            [emg.id]
          )
          await pool.query(
            `INSERT INTO emergency_status_history (emergency_id, from_status, to_status, note)
             VALUES ($1, $2, 'heading_to_hospital', 'Hospital pre-alert acknowledged; ambulance heading to hospital')`,
            [emg.id, emg.status]
          )
          const statusPayload = {
            caseId: emg.case_code,
            status: 'heading_to_hospital' as const,
            note: 'Hospital pre-alert acknowledged; heading to hospital',
            timestamp: new Date().toISOString(),
          }
          emitToRoom('role:admin', 'case:status', statusPayload)
          emitToRoom(`case:${emg.case_code}`, 'case:status', statusPayload)
        }
      } catch {
        // Non-blocking status sync
      }
    }

    res.json({
      id: r.id,
      type: r.type,
      message: r.message,
      emergencyId: r.emergency_id,
      targetRole: r.target_role,
      hospitalId: r.hospital_id,
      acknowledged: r.acknowledged,
      createdAt: r.created_at,
    })
  } catch (err) {
    next(err)
  }
})
