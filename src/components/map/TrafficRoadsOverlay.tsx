import { useEffect, useRef } from 'react'
import { useMap } from 'react-leaflet'
import { TrafficOverlay, type TrafficOverlayStatus } from './trafficOverlay'

/**
 * React-Leaflet adapter for the shared traffic overlay (see ./trafficOverlay.ts).
 * Drop it inside any <MapContainer>; it draws estimated Bengaluru traffic on the roads
 * and reports loading/error state through `onStatus`.
 */
export default function TrafficRoadsOverlay({ enabled = true, onStatus, retryNonce = 0 }: {
  enabled?: boolean
  onStatus?: (status: TrafficOverlayStatus) => void
  /** increase to trigger "Retry" */
  retryNonce?: number
}) {
  const map = useMap()
  const overlayRef = useRef<TrafficOverlay | null>(null)
  const statusRef = useRef(onStatus)
  statusRef.current = onStatus

  useEffect(() => {
    const overlay = new TrafficOverlay(map, (s) => statusRef.current?.(s), { enabled })
    overlayRef.current = overlay
    return () => { overlay.destroy(); overlayRef.current = null }
    // created once per map; `enabled` is applied by the effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map])

  useEffect(() => { overlayRef.current?.setEnabled(enabled) }, [enabled])
  useEffect(() => { if (retryNonce > 0) overlayRef.current?.retry() }, [retryNonce])

  return null
}
