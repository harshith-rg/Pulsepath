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
  ['/dispatch/:attemptId/accept', '/requests/:attemptId/accept', '/admin/dispatch-responses/:attemptId/accept'],
  async (req, res, next) => {
    try {
      const emergencyCase = await acceptAttempt(req.params.attemptId, req.user?.id ?? null)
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


// GET /emergencies/:id/requests: restore the full server-owned response window after refresh.
dispatchRouter.get('/emergencies/:id/requests', async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT da.id AS request_id, da.outcome, da.sent_at, da.offered_at, da.expires_at,
              da.accepted_at, da.responded_at, da.distance_km, da.eta_minutes, now() AS server_now,
              a.id AS ambulance_id, a.label AS ambulance_number, a.vehicle_number,
              u.name AS driver_name, (e.dispatch_assignee_id = a.id) AS is_designated,
              e.case_code, e.type AS emergency_type, e.pickup_address,
              e.assigned_ambulance_id
       FROM dispatch_attempts da
       JOIN emergencies e ON e.id = da.emergency_id
       JOIN ambulances a ON a.id = da.ambulance_id
       LEFT JOIN users u ON u.id = a.driver_id
       WHERE e.id::text = $1 OR e.case_code = $1
       ORDER BY da.sent_at ASC, a.label ASC`,
      [req.params.id]
    )
    res.json(result.rows.map((r) => ({
      id: r.request_id, status: r.outcome === 'expired' ? 'expired' : r.outcome,
      sentAt: new Date(r.sent_at || r.offered_at).toISOString(),
      expiresAt: new Date(r.expires_at).toISOString(),
      serverNow: new Date(r.server_now).toISOString(),
      acceptedAt: r.accepted_at ? new Date(r.accepted_at).toISOString() : null,
      respondedAt: r.responded_at ? new Date(r.responded_at).toISOString() : null,
      distanceKm: r.distance_km == null ? null : Number(r.distance_km),
      etaMinutes: r.eta_minutes == null ? null : Number(r.eta_minutes),
      ambulanceId: r.ambulance_id, ambulanceNumber: r.ambulance_number,
      vehicleNumber: r.vehicle_number, driverName: r.driver_name || 'Unassigned driver',
      isDesignated: Boolean(r.is_designated), emergencyId: r.case_code,
      emergencyType: r.emergency_type, address: r.pickup_address,
      isAssigned: r.assigned_ambulance_id === r.ambulance_id,
    })))
  } catch (err) { next(err) }
})

// GET /admin/dispatch-responses: durable dispatch-offer monitor and response history.
dispatchRouter.get(
  ['/admin/dispatch-responses', '/driver-responses'],
  async (_req, res, next) => {
    try {
      const result = await pool.query(
        `WITH recent_cases AS (
           SELECT e.id, e.created_at
           FROM emergencies e
           ORDER BY e.created_at DESC, e.id DESC
           LIMIT 20
         ),
         ranked_attempts AS (
           SELECT da.*,
                  ROW_NUMBER() OVER (PARTITION BY da.emergency_id ORDER BY da.attempt_no DESC, da.offered_at DESC) AS rn
           FROM dispatch_attempts da
           JOIN recent_cases rc ON rc.id = da.emergency_id
         ),
         bounded_attempts AS (
           SELECT * FROM ranked_attempts
           WHERE outcome IN ('pending', 'accepted') OR rn <= 10
         )
         SELECT da.id AS attempt_id, da.attempt_no, da.outcome, da.offered_at,
                da.sent_at, da.expires_at, da.responded_at, da.accepted_at,
                da.distance_km, da.eta_minutes, da.via, da.rejection_reason, now() AS server_now,
                e.id AS emergency_id, e.case_code, e.type AS emergency_type,
                e.severity, e.reporter_name AS patient_name, e.created_at AS emergency_created_at,
                e.pickup_address, e.pickup_lat, e.pickup_lng, e.is_demo,
                COALESCE(da.ambulance_id, e.assigned_ambulance_id) AS ambulance_id,
                (e.dispatch_assignee_id = da.ambulance_id) AS is_designated,
                a.label AS ambulance_label,
                a.vehicle_number, a.driver_id, COALESCE(u.name, CASE WHEN a.is_test THEN 'Demo Auto-Accept Driver' END) AS driver_name,
                u.phone AS driver_phone,
                (SELECT h.note FROM emergency_status_history h
                 WHERE h.emergency_id = e.id
                   AND h.note ILIKE '%' || a.label || '%'
                   AND h.note ILIKE '%Rejected%'
                 ORDER BY h.changed_at DESC LIMIT 1) AS rejection_note
         FROM recent_cases rc
         JOIN emergencies e ON e.id = rc.id
         LEFT JOIN bounded_attempts da ON da.emergency_id = e.id
         LEFT JOIN ambulances a ON a.id = COALESCE(da.ambulance_id, e.assigned_ambulance_id)
         LEFT JOIN users u ON u.id = a.driver_id
         ORDER BY e.created_at DESC, da.attempt_no ASC, da.offered_at ASC`
      )
      res.json(result.rows.map((r) => ({
        attemptId: r.attempt_id || `case-${r.emergency_id}`,
        attemptNo: r.attempt_no == null ? 0 : Number(r.attempt_no),
        status: r.outcome === 'expired' ? 'timed_out' : (r.outcome || 'not_dispatched'),
        offeredAt: new Date(r.sent_at || r.offered_at || r.emergency_created_at).toISOString(),
        acceptedAt: r.accepted_at ? new Date(r.accepted_at).toISOString() : null,
        reportedAt: new Date(r.emergency_created_at).toISOString(),
        serverNow: new Date(r.server_now).toISOString(),
        distanceKm: r.distance_km == null ? null : Number(r.distance_km),
        etaMinutes: r.eta_minutes == null ? null : Number(r.eta_minutes),
        isDesignated: Boolean(r.is_designated),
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
        rejectionReason: r.rejection_reason || r.rejection_note,
        isDemo: Boolean(r.is_demo),
        demoReassigned: Number(r.attempt_no || 0) > 1,
      })))
    } catch (err) {
      next(err)
    }
  }
)
