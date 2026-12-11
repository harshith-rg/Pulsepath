import http from 'node:http'
import { app } from './app'
import { env } from './config/env'
import { pool } from './db/pool'
import { logger } from './utils/logger'
import { setupSocketIO } from './realtime/socket'
import { startScheduler, stopScheduler } from './modules/dispatch/scheduler'
import { reconcileRecentDemoEmergencies } from './modules/dispatch/service'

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

server.listen(env.PORT, async () => {
  logger.info(`AidFlow backend listening on http://localhost:${env.PORT}`)
  try {
    await pool.query('SELECT 1')
    logger.info('PostgreSQL connection OK')
    await refreshDemoAmbulanceTelemetry()
    heartbeatInterval = setInterval(() => {
      void refreshDemoAmbulanceTelemetry()
    }, 60_000)
    heartbeatInterval.unref()
    startScheduler(1000)
    if (env.SIMULATION_ENABLED) {
      reconcileRecentDemoEmergencies().catch((err) =>
        logger.error({ err }, 'Recent demo emergency reconciliation failed')
      )
    }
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
