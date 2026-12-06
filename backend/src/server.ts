import http from 'node:http'
import { app } from './app'
import { env } from './config/env'
import { pool } from './db/pool'
import { logger } from './utils/logger'
import { setupSocketIO } from './realtime/socket'
import { startScheduler, stopScheduler } from './modules/dispatch/scheduler'
import { startDispatch } from './modules/dispatch/engine'

const server = http.createServer(app)
setupSocketIO(server)

let heartbeatInterval: NodeJS.Timeout | null = null

async function refreshDemoAmbulanceTelemetry() {
  if (!env.SIMULATION_ENABLED) return
  try {
    await pool.query(
      `UPDATE ambulances
       SET last_location_at = now(), updated_at = now()
       WHERE status = 'available'
         AND lat IS NOT NULL
         AND lng IS NOT NULL`
    )
  } catch (err) {
    logger.warn({ err }, 'Failed to refresh demo ambulance telemetry')
  }
}

async function dispatchWaitingCases() {
  if (!env.SIMULATION_ENABLED) return
  try {
    const waitingRes = await pool.query(
      `SELECT id, case_code FROM emergencies
       WHERE status = 'waiting' AND assigned_ambulance_id IS NULL
       ORDER BY created_at DESC
       LIMIT 10`
    )
    if (waitingRes.rows.length > 0) {
      await pool.query(
        `UPDATE emergencies
         SET retry_count = 0, next_retry_at = NULL, updated_at = now()
         WHERE status = 'waiting' AND assigned_ambulance_id IS NULL`
      )
      for (const row of waitingRes.rows) {
        void startDispatch(row.case_code || row.id)
      }
    }
  } catch (err) {
    logger.warn({ err }, 'Failed to re-dispatch waiting cases on startup')
  }
}

server.listen(env.PORT, async () => {
  logger.info(`AidFlow backend listening on http://localhost:${env.PORT}`)
  try {
    await pool.query('SELECT 1')
    logger.info('PostgreSQL connection OK')
    await refreshDemoAmbulanceTelemetry()
    await dispatchWaitingCases()
    heartbeatInterval = setInterval(() => {
      void refreshDemoAmbulanceTelemetry()
    }, 60_000)
    heartbeatInterval.unref()
    startScheduler(2000)
  } catch (err) {
    logger.error({ err }, 'Cannot reach PostgreSQL. Check DATABASE_URL, then run "npm run db:reset".')
  }
})

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down...`)
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval)
    heartbeatInterval = null
  }
  stopScheduler()
  server.close(async () => {
    await pool.end()
    process.exit(0)
  })
  setTimeout(() => process.exit(1), 5000).unref()
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
