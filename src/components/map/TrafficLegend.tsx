import './trafficLegend.css'
import { TRAFFIC_LEGEND } from '../../services/trafficModel'
import type { TrafficOverlayStatus } from './trafficOverlay'

/** The three legend entries: text and colours come from the same constants the map draws with. */
export function TrafficLegendItems({ counts, className = '' }: { counts?: TrafficOverlayStatus['counts']; className?: string }) {
  return (
    <>
      {TRAFFIC_LEGEND.map((item) => (
        <span key={item.category} className={`af-legend-item ${className}`} data-traffic-legend={item.category}>
          <i style={{ background: item.color }} />
          <b>{item.word}</b> – {item.label}
          {counts && counts.total > 0 ? <em>{counts[item.category]}</em> : null}
        </span>
      ))}
    </>
  )
}

export function trafficToggleLabel(on: boolean, status?: TrafficOverlayStatus): string {
  if (!on) return 'Traffic: OFF'
  switch (status?.state) {
    case 'off':
    case 'loading': return 'Traffic: LOADING…'
    case 'error': return 'Traffic: UNAVAILABLE'
    case 'partial': return 'Traffic: PARTIAL'
    case 'zoom': return 'Traffic: ZOOM IN'
    default: return 'Traffic: ON'
  }
}

/** One-line honest status under the legend. */
export function TrafficStatusLine({ status, onRetry }: { status?: TrafficOverlayStatus; onRetry?: () => void }) {
  if (!status || status.state === 'off') return null
  const bad = status.state === 'error' || status.state === 'partial'
  return (
    <small className={`af-traffic-status af-traffic-status-${status.state}`} role={bad ? 'alert' : 'status'} data-traffic-state={status.state}>
      {status.state === 'loading' && <span className="af-spinner" aria-hidden="true" />}
      {status.message}
      {status.state === 'ready' || status.state === 'partial' ? ' · ESTIMATED demo traffic, not live data' : ''}
      {bad && onRetry ? <button type="button" className="af-traffic-retry" onClick={onRetry}>Retry now</button> : null}
    </small>
  )
}
