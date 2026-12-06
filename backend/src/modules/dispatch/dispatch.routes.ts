import { Router } from 'express'
import { z } from 'zod'
import { requireAuth, requireRole } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { acceptAttempt, rejectAttempt } from './service'
import { pool } from '../../db/pool'

export const dispatchRouter = Router()

const rejectSchema = z.object({
  reason: z.string().optional(),
})

dispatchRouter.post(
  '/dispatch/:attemptId/accept',
  requireAuth,
  requireRole('driver', 'admin'),
  async (req, res, next) => {
    try {
      const emergencyCase = await acceptAttempt(req.params.attemptId, req.user!.id)
      res.json(emergencyCase)
    } catch (err) {
      next(err)
    }
  }
)

dispatchRouter.post(
  '/dispatch/:attemptId/reject',
  requireAuth,
  requireRole('driver', 'admin'),
  validate({ body: rejectSchema }),
  async (req, res, next) => {
    try {
      await rejectAttempt(req.params.attemptId, req.user!.id, req.body?.reason)
      res.json({ message: 'Offer rejected successfully' })
    } catch (err) {
      next(err)
    }
  }
)


// Demo Control Room endpoints (no auth required for classroom prototype)
dispatchRouter.post(
  '/admin/dispatch-responses/:attemptId/accept',
  async (req, res, next) => {
    try {
      const emergencyCase = await acceptAttempt(req.params.attemptId, null)
      res.json(emergencyCase)
    } catch (err) {
      next(err)
    }
  }
)

dispatchRouter.post(
  '/admin/dispatch-responses/:attemptId/reject',
  validate({ body: rejectSchema }),
  async (req, res, next) => {
    try {
      await rejectAttempt(req.params.attemptId, null, req.body?.reason)
      res.json({ message: 'Offer rejected successfully' })
    } catch (err) {
      next(err)
    }
  }
)

// GET /admin/dispatch-responses: durable dispatch-offer monitor and response history.
dispatchRouter.get(
  '/admin/dispatch-responses',
  async (_req, res, next) => {
    try {
      const result = await pool.query(
        `WITH recent_cases AS (
           SELECT e.id, e.created_at
           FROM emergencies e
           ORDER BY e.created_at DESC, e.id DESC
           LIMIT 20
         )
         SELECT da.id AS attempt_id, da.attempt_no, da.outcome, da.offered_at,
                da.expires_at, da.responded_at, da.via,
                e.id AS emergency_id, e.case_code, e.type AS emergency_type,
                e.severity, e.reporter_name AS patient_name, e.created_at AS emergency_created_at,
                e.pickup_address, e.pickup_lat, e.pickup_lng, e.is_demo,
                COALESCE(da.ambulance_id, e.assigned_ambulance_id) AS ambulance_id, a.label AS ambulance_label,
                a.vehicle_number, a.driver_id, u.name AS driver_name,
                u.phone AS driver_phone,
                (SELECT h.note FROM emergency_status_history h
                 WHERE h.emergency_id = e.id
                   AND h.note ILIKE '%' || a.label || '%'
                   AND h.note ILIKE '%Rejected%'
                 ORDER BY h.changed_at DESC LIMIT 1) AS rejection_note
         FROM recent_cases rc
         JOIN emergencies e ON e.id = rc.id
         LEFT JOIN dispatch_attempts da ON da.emergency_id = e.id
         LEFT JOIN ambulances a ON a.id = COALESCE(da.ambulance_id, e.assigned_ambulance_id)
         LEFT JOIN users u ON u.id = a.driver_id
         ORDER BY e.created_at DESC, da.attempt_no ASC, da.offered_at ASC`
      )
      res.json(result.rows.map((r) => ({
        attemptId: r.attempt_id || `case-${r.emergency_id}`,
        attemptNo: r.attempt_no == null ? 0 : Number(r.attempt_no),
        status: r.outcome || 'not_dispatched',
        offeredAt: new Date(r.offered_at || r.emergency_created_at).toISOString(),
        expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
        respondedAt: r.responded_at ? new Date(r.responded_at).toISOString() : null,
        via: r.via || 'not_offered',
        caseId: r.case_code,
        emergencyId: r.emergency_id,
        emergencyType: r.emergency_type,
        patientName: r.patient_name || 'Not provided',
        severity: r.severity,
        location: r.pickup_address || `${r.pickup_lat}, ${r.pickup_lng}`,
        ambulanceId: r.ambulance_id || '',
        ambulanceLabel: r.ambulance_label || 'Not assigned yet',
        vehicleNumber: r.vehicle_number || '—',
        driverId: r.driver_id,
        driverName: r.driver_name || 'Not assigned yet',
        driverPhone: r.driver_phone || '—',
        rejectionReason: r.rejection_note,
        isDemo: Boolean(r.is_demo),
      })))
    } catch (err) {
      next(err)
    }
  }
)
