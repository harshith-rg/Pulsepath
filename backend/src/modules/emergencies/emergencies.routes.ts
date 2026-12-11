import { Router } from 'express'
import { z } from 'zod'
import { requireAuth, requireRole, optionalAuth } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import {
  createEmergencyCase,
  getEmergencyCase,
  listEmergencyCases,
  cancelEmergencyCase,
  completeEmergencyCase,
  assignEmergencyCase,
  type ActorInfo,
} from './emergencies.service'
import { EMERGENCY_TYPES, type CaseStatus, type EmergencyTypeId, type Severity } from '../../types/contract'
import { forbidden, badRequest, notFound } from '../../utils/errors'
import { emitToRoom, emitToAll } from '../../realtime/events'
import { pool } from '../../db/pool'
import { offerNext } from '../dispatch/engine'

export const emergenciesRouter = Router()

const emergencyTypeIds = EMERGENCY_TYPES.map((t) => t.id) as [string, ...string[]]

const createSchema = z.object({
  type: z.enum(emergencyTypeIds as any),
  reporterName: z.string().min(2, 'Reporter name must be at least 2 characters'),
  reporterPhone: z.string().min(7, 'Phone number must be at least 7 digits'),
  description: z.string().max(1000).optional(),
  pickup: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    address: z.string().optional(),
  }),
  source: z.enum(['web', 'call', 'manual']).optional(),
  severity: z.enum(['critical', 'high', 'medium']).optional(),
  callSessionId: z.string().uuid().optional(),
})

const cancelSchema = z.object({
  reason: z.string().min(1, 'Reason for cancellation is required'),
})

const assignSchema = z.object({
  ambulanceId: z.string().uuid('Valid ambulance ID is required'),
})

emergenciesRouter.post(
  '/emergencies',
  optionalAuth,
  validate({ body: createSchema }),
  async (req, res, next) => {
    try {
      const actor: ActorInfo = req.user
        ? { id: req.user.id, role: req.user.role, hospitalId: req.user.hospitalId }
        : { id: null, role: 'patient' }

      // Non-admins cannot submit source 'call' or 'manual'
      if ((req.body.source === 'call' || req.body.source === 'manual') && actor.role !== 'admin') {
        throw forbidden("Only administrators can report emergencies with source 'call' or 'manual'.")
      }

      const result = await createEmergencyCase(req.body, actor)
      const alertMessage = `NEW EMERGENCY: ${result.type} reported by ${result.reporterName} at ${result.pickup.address || `${result.pickup.lat.toFixed(5)}, ${result.pickup.lng.toFixed(5)}`}`
      const alert = await pool.query(
        `INSERT INTO alerts (type, message, emergency_id, target_role) VALUES ('emergency_reported', $1, (SELECT id FROM emergencies WHERE case_code=$2), 'admin') RETURNING id, created_at`,
        [alertMessage, result.id]
      )
      emitToRoom('role:admin', 'case:created', { caseId: result.id, emergency: result })
      emitToAll('emergency:new', { caseId: result.id, emergency: result })
      emitToRoom('role:admin', 'alert:new', { id: alert.rows[0].id, type: 'emergency_reported', message: alertMessage, emergencyId: result.id, targetRole: 'admin', createdAt: alert.rows[0].created_at })
      res.status(201).json(result)
    } catch (err) {
      next(err)
    }
  }
)

emergenciesRouter.post('/emergencies/:id/designate-ambulance', optionalAuth, async (req, res, next) => {
  try {
    if (req.user && req.user.role !== 'admin') throw forbidden('Only a dispatcher can designate an ambulance.')
    const schema = z.object({ ambulanceId: z.string().uuid() })
    const { ambulanceId } = schema.parse(req.body)
    const updated = await pool.connect()
    try {
      await updated.query('BEGIN')
      const emergency = await updated.query(
        `SELECT id, case_code, dispatch_assignee_id FROM emergencies
         WHERE id::text = $1 OR case_code = $1 FOR UPDATE`,
        [req.params.id]
      )
      if (!emergency.rows[0]) throw notFound('Emergency')
      const pending = await updated.query(
        `SELECT id FROM dispatch_attempts
         WHERE emergency_id = $1 AND ambulance_id = $2 AND outcome = 'pending' AND expires_at > now()
         LIMIT 1`,
        [emergency.rows[0].id, ambulanceId]
      )
      if (!pending.rows[0]) throw badRequest('This ambulance has no active pending request for this emergency.')
      await updated.query(
        `UPDATE emergencies SET dispatch_assignee_id = $1, updated_at = now() WHERE id = $2`,
        [ambulanceId, emergency.rows[0].id]
      )
      await updated.query('COMMIT')
      emitToAll('request:update', {
        attemptId: pending.rows[0].id, caseId: emergency.rows[0].case_code,
        ambulanceId, status: 'pending',
      })
      res.json({ emergencyId: emergency.rows[0].id, designatedAmbulanceId: ambulanceId })
    } catch (err) {
      await updated.query('ROLLBACK')
      throw err
    } finally { updated.release() }
  } catch (err) { next(err) }
})

emergenciesRouter.post('/emergencies/:id/retry-dispatch', optionalAuth, async (req, res, next) => {
  try {
    if (req.user && req.user.role !== 'admin') throw forbidden('Only a dispatcher can retry dispatch.')
    const result = await offerNext(req.params.id)
    if (!result) {
      res.status(409).json({ message: 'No eligible ambulance is currently available. Check the fleet and try again.' })
      return
    }
    res.status(202).json({ message: 'A new dispatch round has been sent.', attemptId: result.attemptId, expiresAt: result.expiresAt.toISOString() })
  } catch (err) { next(err) }
})

emergenciesRouter.get('/emergencies', requireAuth, requireRole('admin', 'hospital'), async (req, res, next) => {
  try {
    const actor: ActorInfo = {
      id: req.user!.id,
      role: req.user!.role,
      hospitalId: req.user!.hospitalId,
    }

    const filters = {
      status: req.query.status as CaseStatus | undefined,
      type: req.query.type as EmergencyTypeId | undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
      cursor: req.query.cursor as string | undefined,
    }

    const cases = await listEmergencyCases(filters, actor)
    res.status(200).json(cases)
  } catch (err) {
    next(err)
  }
})

// Public read-only feed for the classroom/demo Control Room. Do not expose this mode on a production deployment.
emergenciesRouter.get('/control-room/cases', async (_req, res, next) => {
  try {
    const cases = await listEmergencyCases({ limit: 1000 }, { id: null, role: 'admin' })
    res.status(200).json(cases)
  } catch (err) { next(err) }
})

emergenciesRouter.get('/control-room/cases/:id', async (req, res, next) => {
  try {
    const result = await getEmergencyCase(req.params.id, { id: null, role: 'admin' })
    res.status(200).json(result)
  } catch (err) { next(err) }
})

emergenciesRouter.post('/control-room/cases/:id/status', async (req, res, next) => {
  try {
    const targetStatus = String(req.body?.status || '').trim() as CaseStatus
    if (!['en_route', 'reached_patient', 'heading_to_hospital', 'handed_over', 'completed'].includes(targetStatus)) {
      res.status(400).json({ error: { message: 'Invalid target status.' } })
      return
    }
    const current = await getEmergencyCase(req.params.id, { id: null, role: 'admin' })
    if (current.status === 'completed' || current.status === 'cancelled') {
      res.status(200).json(current)
      return
    }
    if (targetStatus === 'completed') {
      const completed = await completeEmergencyCase(req.params.id, { id: null, role: 'admin' })
      const payload = {
        caseId: completed.id,
        status: 'completed' as const,
        note: 'Ambulance arrived at hospital; case completed',
        timestamp: new Date().toISOString(),
      }
      emitToRoom('role:admin', 'case:status', payload)
      emitToRoom(`case:${completed.id}`, 'case:status', payload)
      res.status(200).json(completed)
      return
    }
    await pool.query(
      'UPDATE emergencies SET status = $1, updated_at = now() WHERE case_code = $2 OR id::text = $2',
      [targetStatus, req.params.id]
    )
    const updated = await getEmergencyCase(req.params.id, { id: null, role: 'admin' })
    const payload = {
      caseId: updated.id,
      status: targetStatus,
      note: `Status updated to ${targetStatus}`,
      timestamp: new Date().toISOString(),
    }
    emitToRoom('role:admin', 'case:status', payload)
    emitToRoom(`case:${updated.id}`, 'case:status', payload)
    res.status(200).json(updated)
  } catch (err) { next(err) }
})

emergenciesRouter.get('/emergencies/:id', optionalAuth, async (req, res, next) => {
  try {
    const actor: ActorInfo | undefined = req.user
      ? { id: req.user.id, role: req.user.role, hospitalId: req.user.hospitalId }
      : undefined

    const result = await getEmergencyCase(req.params.id, actor)
    res.status(200).json(result)
  } catch (err) {
    next(err)
  }
})

emergenciesRouter.post(
  '/control-room/cases/:id/cancel',
  async (req, res, next) => {
    try {
      const reason = String(req.body?.reason || '').trim() || 'Cancelled by caller'
      const result = await cancelEmergencyCase(req.params.id, reason, { id: null, role: 'admin' })
      res.status(200).json(result)
    } catch (err) {
      next(err)
    }
  }
)

emergenciesRouter.post(
  '/emergencies/:id/cancel',
  requireAuth,
  validate({ body: cancelSchema }),
  async (req, res, next) => {
    try {
      const actor: ActorInfo = {
        id: req.user!.id,
        role: req.user!.role,
        hospitalId: req.user!.hospitalId,
      }
      const result = await cancelEmergencyCase(req.params.id, req.body.reason, actor)
      res.status(200).json(result)
    } catch (err) {
      next(err)
    }
  }
)

emergenciesRouter.post('/emergencies/:id/complete', requireAuth, requireRole('admin'), async (req, res, next) => {
  try {
    const actor: ActorInfo = {
      id: req.user!.id,
      role: req.user!.role,
      hospitalId: req.user!.hospitalId,
    }
    const result = await completeEmergencyCase(req.params.id, actor)
    res.status(200).json(result)
  } catch (err) {
    next(err)
  }
})

emergenciesRouter.post(
  '/emergencies/:id/assign',
  requireAuth,
  requireRole('admin'),
  validate({ body: assignSchema }),
  async (req, res, next) => {
    try {
      const actor: ActorInfo = {
        id: req.user!.id,
        role: req.user!.role,
        hospitalId: req.user!.hospitalId,
      }
      const result = await assignEmergencyCase(req.params.id, req.body.ambulanceId, actor)
      res.status(200).json(result)
    } catch (err) {
      next(err)
    }
  }
)
