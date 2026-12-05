import hospitalDirectory from './hospital_directory.json'
import mergedHospitals from './bengaluru_hospitals_merged.json'

/**
 * Bengaluru-only geography and hospital data.
 *
 * The supplied national hospital directory has ~10,800 records. The Control Room
 * only operates in Bengaluru, so this module filters the directory down to the
 * Bengaluru Urban / Bengaluru Rural hospitals that sit inside the city's
 * operating area, and defines the map bounds that keep the satellite map locked
 * to the city.
 */

export const BENGALURU_CENTER: [number, number] = [12.9716, 77.5946]

/** Operating area of the Control Room map (Bengaluru metropolitan region). */
export const BENGALURU_BOUNDS = { south: 12.7, west: 77.3, north: 13.3, east: 77.9 } as const

export const BENGALURU_BOUNDS_LEAFLET: [[number, number], [number, number]] = [
  [BENGALURU_BOUNDS.south, BENGALURU_BOUNDS.west],
  [BENGALURU_BOUNDS.north, BENGALURU_BOUNDS.east],
]

export function isInBengaluru(lat: number, lng: number): boolean {
  return (
    lat >= BENGALURU_BOUNDS.south &&
    lat <= BENGALURU_BOUNDS.north &&
    lng >= BENGALURU_BOUNDS.west &&
    lng <= BENGALURU_BOUNDS.east
  )
}

export type DirectoryHospital = {
  id: string
  name: string
  lat: number
  lng: number
  address: string
  state: string
  district: string
  phone: string
  beds: number | null
  icuBeds: number | null
  emergencyServices: string
  specialties: string
  facilities: string
  category: string
  careType?: string
  ambulancePhone?: string
  website?: string
  doctors?: number | null
  accreditation?: string
  established?: string
}

const BENGALURU_DISTRICTS = new Set(['Bengaluru Urban', 'Bengaluru Rural'])

export const bengaluruHospitals: DirectoryHospital[] = (hospitalDirectory as DirectoryHospital[])
  .filter(
    (h) =>
      BENGALURU_DISTRICTS.has(h.district) &&
      Number.isFinite(h.lat) &&
      Number.isFinite(h.lng) &&
      isInBengaluru(h.lat, h.lng),
  )
  .map((h) => ({ ...h, name: String(h.name || 'Hospital').replace(/\s*\n\s*/g, ' ').trim() }))

/**
 * Every Bengaluru hospital we hold: the directory records above plus the larger
 * merged Bengaluru dataset (OpenGovernmentData / GeoJSON + hospital CSV).
 * Duplicates (same name within ~250 m) are dropped, keeping the directory record
 * because it carries the richer fields. Used by the Hospitals page so its map
 * and list show the whole city rather than only the ~600 directory rows.
 */
const normName = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
type MergedHospital = { id: string; name: string; lat: number; lng: number; address?: string; phone?: string; emergencyServices?: string; district?: string; state?: string; category?: string }
function buildAllBengaluruHospitals(): DirectoryHospital[] {
  const out: DirectoryHospital[] = [...bengaluruHospitals]
  const byName = new Map<string, DirectoryHospital[]>()
  for (const h of out) {
    const k = normName(h.name)
    byName.set(k, [...(byName.get(k) || []), h])
  }
  for (const m of mergedHospitals as MergedHospital[]) {
    if (!Number.isFinite(m.lat) || !Number.isFinite(m.lng) || !isInBengaluru(m.lat, m.lng)) continue
    const name = String(m.name || 'Hospital').replace(/\s*\n\s*/g, ' ').trim()
    const k = normName(name)
    const dup = (byName.get(k) || []).some((h) => Math.abs(h.lat - m.lat) < 0.0025 && Math.abs(h.lng - m.lng) < 0.0025)
    if (dup) continue
    const rec: DirectoryHospital = {
      id: m.id, name, lat: m.lat, lng: m.lng, address: m.address || '', state: m.state || 'Karnataka',
      district: m.district || 'Bengaluru Urban', phone: m.phone || '', beds: null, icuBeds: null,
      emergencyServices: m.emergencyServices || '', specialties: '', facilities: '', category: m.category || '',
    }
    out.push(rec)
    byName.set(k, [...(byName.get(k) || []), rec])
  }
  return out
}
export const bengaluruAllHospitals: DirectoryHospital[] = buildAllBengaluruHospitals()

/**
 * Demonstration capacity figures.
 *
 * The directory has almost no usable bed counts (and a few clearly corrupt ones),
 * so capacity is a small, deterministic, clearly-simulated figure per hospital:
 *   total beds 12-60, ICU beds 2-8, ventilators 1-ICU beds.
 * Real directory values are used only when they are plausible, and are capped
 * into the same range.
 */
export function hospitalCapacity(h: Pick<DirectoryHospital, 'id' | 'name' | 'beds' | 'icuBeds'>) {
  const seed = Array.from(h.id || h.name).reduce((n, c) => n + c.charCodeAt(0), 0)
  const plausibleBeds = h.beds && h.beds > 0 && h.beds <= 2000 ? h.beds : 0
  const plausibleIcu = h.icuBeds && h.icuBeds > 0 && h.icuBeds <= 200 ? h.icuBeds : 0
  const beds = plausibleBeds ? Math.max(12, Math.min(60, plausibleBeds)) : 12 + (seed % 49)
  const icuDerived = Math.round(beds * (0.08 + (seed % 6) / 100))
  const icu = Math.max(2, Math.min(8, plausibleIcu || icuDerived, beds - 1))
  const ventilators = Math.max(1, Math.min(icu, Math.round(icu * (0.4 + (seed % 4) / 10))))
  const utilization = 58 + (seed % 37)
  return { beds, icu, ventilators, utilization, estimated: !plausibleBeds || !plausibleIcu }
}
