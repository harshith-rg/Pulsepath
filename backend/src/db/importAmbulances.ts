import fs from 'node:fs'
import path from 'node:path'
import { pool } from './pool'
import { logger } from '../utils/logger'

interface JsonAmbulance {
  id?: string
  label?: string
  vehicleNumber?: string
  lat?: number
  lng?: number
  status?: string
}

export async function importAmbulances() {
  const filePath = path.resolve(__dirname, '../../../public/bengaluru_ambulances_demo.json')
  if (!fs.existsSync(filePath)) {
    logger.warn({ filePath }, 'bengaluru_ambulances_demo.json not found; skipping ambulance import.')
    return { imported: 0, skipped: 0 }
  }

  const raw = fs.readFileSync(filePath, 'utf8')
  const items: JsonAmbulance[] = JSON.parse(raw)
  let imported = 0
  let skipped = 0

  for (const item of items) {
    const label = item.label || item.id
    const vehicleNumber = item.vehicleNumber
    if (!label || !vehicleNumber || typeof item.lat !== 'number' || typeof item.lng !== 'number') {
      skipped++
      continue
    }
    if (Number.isNaN(item.lat) || Number.isNaN(item.lng) || item.lat < -90 || item.lat > 90 || item.lng < -180 || item.lng > 180) {
      skipped++
      continue
    }

    const status = item.status === 'Offline' ? 'offline' : 'available'
    const res = await pool.query(
      `INSERT INTO ambulances (label, vehicle_number, driver_id, status, lat, lng, last_location_at, is_test)
       VALUES ($1, $2, NULL, $3, $4, $5, now(), TRUE)
       ON CONFLICT (vehicle_number) DO NOTHING`,
      [label, vehicleNumber, status, item.lat, item.lng]
    )
    if (res.rowCount && res.rowCount > 0) imported++
    else skipped++
  }

  logger.info({ imported, skipped }, 'Bengaluru demo ambulance import complete.')
  return { imported, skipped }
}

if (require.main === module) {
  importAmbulances()
    .then(() => pool.end())
    .catch((err) => {
      logger.error(err)
      process.exit(1)
    })
}

