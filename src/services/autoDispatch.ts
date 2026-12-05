import { dijkstra } from './dijkstra'
import { loadRoadGraphForPoints, nearestNodes, haversineM } from './roadGraph'
import { edgeWeights, LAST_MILE_SPEED_KMH } from './dispatchRouting'

export interface FleetUnit { id: string; lat: number; lng: number; status: string }

export interface DispatchChoice {
  ambulanceId: string
  /** estimated drive time to the emergency, minutes (modelled traffic) */
  etaMin: number
  distanceKm: number
  /** how many available ambulances were compared */
  considered: number
  method: 'dijkstra' | 'straight-line'
  /** ranking of everything compared, fastest first */
  ranking: Array<{ id: string; etaMin: number; distanceKm: number }>
}

const MAX_CANDIDATES = 6
const MAX_RADIUS_KM = 40

/**
 * Picks the available ambulance with the shortest Dijkstra travel time to the
 * emergency. To keep it fast the closest few units by straight-line distance are
 * shortlisted, then ONE road graph covering all of them and the emergency is
 * built and Dijkstra runs from each shortlisted ambulance.
 * Falls back to straight-line distance when road data cannot be downloaded.
 */
export async function chooseNearestAmbulance(
  incident: { lat: number; lng: number },
  fleet: FleetUnit[],
  signal?: AbortSignal,
  /** moment used for the traffic model, so every screen ranks the fleet identically */
  when?: Date,
): Promise<DispatchChoice | null> {
  const shortlist = fleet
    .filter((u) => u.status === 'Available' && Number.isFinite(u.lat) && Number.isFinite(u.lng))
    .map((u) => ({ u, d: haversineM(u.lat, u.lng, incident.lat, incident.lng) / 1000 }))
    .filter((x) => x.d <= MAX_RADIUS_KM)
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_CANDIDATES)
  if (shortlist.length === 0) return null

  const straight = (): DispatchChoice => {
    const ranking = shortlist.map(({ u, d }) => ({ id: u.id, distanceKm: Math.round(d * 10) / 10, etaMin: Math.max(2, Math.round((d / 35) * 60)) }))
    return { ambulanceId: ranking[0].id, etaMin: ranking[0].etaMin, distanceKm: ranking[0].distanceKm, considered: shortlist.length, method: 'straight-line', ranking }
  }

  try {
    const g = await loadRoadGraphForPoints([incident, ...shortlist.map((x) => x.u)], signal)
    const { edgeSeconds } = edgeWeights(g, when)
    const ends = nearestNodes(g, incident.lat, incident.lng, 3)
    if (!ends.length) return straight()
    const ranking: DispatchChoice['ranking'] = []
    for (const { u } of shortlist) {
      let best: { sec: number; m: number } | null = null
      for (const s of nearestNodes(g, u.lat, u.lng, 2)) {
        for (const t of ends) {
          const res = dijkstra(g, s.node, t.node, (e) => edgeSeconds[e])
          if (!res.reachable) continue
          let m = s.distM + t.distM
          for (const e of res.edges) m += g.edgeLenM[e]
          const sec = res.cost + ((s.distM + t.distM) / 1000 / LAST_MILE_SPEED_KMH) * 3600
          if (!best || sec < best.sec) best = { sec, m }
          break // nearest reachable end node is enough for this start node
        }
      }
      if (best) ranking.push({ id: u.id, etaMin: Math.max(1, Math.round(best.sec / 60)), distanceKm: Math.round(best.m / 100) / 10, })
    }
    if (ranking.length === 0) return straight()
    ranking.sort((a, b) => a.etaMin - b.etaMin || a.distanceKm - b.distanceKm)
    return { ambulanceId: ranking[0].id, etaMin: ranking[0].etaMin, distanceKm: ranking[0].distanceKm, considered: shortlist.length, method: 'dijkstra', ranking }
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    return straight()
  }
}
