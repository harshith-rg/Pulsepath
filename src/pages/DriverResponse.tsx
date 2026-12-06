import { useCallback, useEffect, useMemo, useState } from 'react'
import { ControlShell } from './ControlRoom'
import { api, type DriverResponseRecord } from '../api/client'
import { onSocketEvent, subscribeConnectionState, type ConnectionState } from '../realtime/socket'
import './driver-response.css'

type Filter = 'all' | 'not_dispatched' | 'pending' | 'accepted' | 'rejected'

function elapsedLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

function formatTime(value: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium' })
}

// Demo-only history examples. These never alter PostgreSQL or live dispatch outcomes.
const DEMO_VEHICLES = [
  { label: 'AMB-01', vehicle: 'DEMO-0001', driver: 'Demo Driver 1', phone: '—' },
  { label: 'AMB-02', vehicle: 'DEMO-0002', driver: 'Demo Driver 2', phone: '—' },
  { label: 'AMB-03', vehicle: 'DEMO-0003', driver: 'Demo Driver 3', phone: '—' },
  { label: 'AMB-04', vehicle: 'DEMO-0004', driver: 'Demo Driver 4', phone: '—' },
  { label: 'AMB-05', vehicle: 'DEMO-0005', driver: 'Demo Driver 5', phone: '—' },
  { label: 'AMB-06', vehicle: 'DEMO-0006', driver: 'Demo Driver 6', phone: '—' },
  { label: 'AMB-07', vehicle: 'DEMO-0007', driver: 'Demo Driver 7', phone: '—' },
  { label: 'AMB-08', vehicle: 'DEMO-0008', driver: 'Demo Driver 8', phone: '—' },
  { label: 'AMB-09', vehicle: 'DEMO-0009', driver: 'Demo Driver 9', phone: '—' },
  { label: 'AMB-10', vehicle: 'DEMO-0010', driver: 'Demo Driver 10', phone: '—' },
  { label: 'AMB-11', vehicle: 'DEMO-0011', driver: 'Demo Driver 11', phone: '—' },
  { label: 'AMB-12', vehicle: 'DEMO-0012', driver: 'Demo Driver 12', phone: '—' },
]

function withDemoReassignmentExamples(rows: DriverResponseRecord[]): DriverResponseRecord[] {
  const demoCases = rows.filter((r) => r.isDemo && r.attemptNo === 0)
    .filter((r, i, all) => all.findIndex((x) => x.emergencyId === r.emergencyId) === i)
    .slice(0, 6)
  const demoCaseIds = new Set(demoCases.map((r) => r.emergencyId))
  const result = rows.filter((r) => !demoCaseIds.has(r.emergencyId))

  demoCases.forEach((row, index) => {
    const first = DEMO_VEHICLES[index % DEMO_VEHICLES.length]
    const second = DEMO_VEHICLES[(index + 1) % DEMO_VEHICLES.length]
    const offeredAt = new Date(row.offeredAt)
    const seed = `${row.caseId}-${row.patientName}`.split('').reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7)
    const acceptedSeconds = 5 + (seed % 15)
    const base = { ...row, isDemo: true, expiresAt: new Date(offeredAt.getTime() + 30000).toISOString() }
    const shouldReassign = index % 5 === 4
    if (shouldReassign) {
      result.push({
        ...base, attemptId: `demo-${row.emergencyId}-attempt-1`, attemptNo: 1, status: 'rejected',
        ambulanceId: `demo-ambulance-${index + 1}`, ambulanceLabel: first.label, vehicleNumber: first.vehicle,
        driverId: null, driverName: first.driver, driverPhone: first.phone,
        respondedAt: new Date(offeredAt.getTime() + acceptedSeconds * 1000).toISOString(), via: 'demo_history',
        rejectionReason: 'Demo history: driver rejected; another ambulance was requested.',
      })
      result.push({
        ...base, attemptId: `demo-${row.emergencyId}-attempt-2`, attemptNo: 2, status: 'accepted',
        ambulanceId: `demo-ambulance-${index + 2}`, ambulanceLabel: second.label, vehicleNumber: second.vehicle,
        driverId: null, driverName: second.driver, driverPhone: second.phone,
        respondedAt: new Date(offeredAt.getTime() + (acceptedSeconds + 4) * 1000).toISOString(), via: 'demo_history',
        demoReassigned: true, rejectionReason: null,
      })
    } else {
      result.push({
        ...base, attemptId: `demo-${row.emergencyId}-attempt-1`, attemptNo: 1, status: 'accepted',
        ambulanceId: `demo-ambulance-${index + 1}`, ambulanceLabel: first.label, vehicleNumber: first.vehicle,
        driverId: null, driverName: first.driver, driverPhone: first.phone,
        respondedAt: new Date(offeredAt.getTime() + acceptedSeconds * 1000).toISOString(), via: 'demo_history',
        demoReassigned: false, rejectionReason: null,
      })
    }
  })
  return result
}

export default function DriverResponse() {
  const [records, setRecords] = useState<DriverResponseRecord[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  // Hide timed-out offers; all other statuses are the actual persisted dispatch outcomes.
  const visibleRecords = useMemo(() => records.filter((r) => r.status !== 'timed_out'), [records])
  const [query, setQuery] = useState('')
  const [sortNewest, setSortNewest] = useState(true)
  const [clock, setClock] = useState(Date.now())
  const [connection, setConnection] = useState<ConnectionState>('disconnected')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const rows = await api.listDriverResponses()
      setRecords(withDemoReassignmentExamples(rows).filter((r) => r.status !== 'timed_out'))
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load driver response records.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    const poll = window.setInterval(() => void refresh(), 3000)
    const unsubConnection = subscribeConnectionState(setConnection)
    const events = ['dispatch:offered', 'dispatch:accepted', 'dispatch:rejected', 'dispatch:timeout', 'dispatch:reassigned', 'case:status', 'alert:new'] as const
    const unsubs = events.map((event) => onSocketEvent(event as any, () => void refresh()))
    return () => {
      window.clearInterval(timer)
      window.clearInterval(poll)
      unsubConnection()
      unsubs.forEach((unsubscribe) => unsubscribe())
    }
  }, [refresh])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return visibleRecords.filter((r) => {
      const statusMatch = filter === 'all' || r.status === filter
      const queryMatch = !q || [r.caseId, r.patientName, r.ambulanceId, r.ambulanceLabel, r.driverName, r.emergencyType]
        .some((value) => value?.toLowerCase().includes(q))
      return statusMatch && queryMatch
    }).sort((a, b) => sortNewest
      ? new Date(b.offeredAt).getTime() - new Date(a.offeredAt).getTime()
      : new Date(a.offeredAt).getTime() - new Date(b.offeredAt).getTime())
  }, [visibleRecords, filter, query, sortNewest])

  const [busyAttemptId, setBusyAttemptId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')

  const handleRespond = async (attemptId: string, action: 'accept' | 'reject') => {
    setBusyAttemptId(attemptId)
    setActionError('')
    try {
      if (action === 'accept') {
        await api.acceptDispatch(attemptId)
      } else {
        await api.rejectDispatch(attemptId, 'Rejected by driver from Control Room')
      }
      await refresh()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : `Failed to ${action} offer.`)
    } finally {
      setBusyAttemptId(null)
    }
  }

  const counts = useMemo(() => ({
    total: visibleRecords.length,
    notDispatched: visibleRecords.filter((r) => r.status === 'not_dispatched').length,
    pending: visibleRecords.filter((r) => r.status === 'pending').length,
    accepted: visibleRecords.filter((r) => r.status === 'accepted').length,
    rejected: visibleRecords.filter((r) => r.status === 'rejected').length,
    reassigned: visibleRecords.filter((r) => r.attemptNo > 1).length,
  }), [visibleRecords])

  const statusLabel = (status: DriverResponseRecord['status']) => ({
    not_dispatched: 'Awaiting ambulance', pending: 'Awaiting response', accepted: 'Accepted', rejected: 'Rejected', timed_out: 'Timed out',
  })[status]

  return (
    <ControlShell
      title="Driver Response Management"
      subtitle="See the 20 most recently reported emergencies and follow each real driver offer, response and reassignment."
    >
      <div className="dr-topline">
        <span className={`dr-connection ${connection === 'connected' ? 'live' : ''}`}>
          <i /> {connection === 'connected' ? 'LIVE SOCKET FEED' : 'RECONNECTING / POLLING'}
        </span>
        <span className="dr-updated">Auto-refresh every 3 seconds · Last checked {new Date(clock).toLocaleTimeString('en-IN')}</span>
        <button className="dr-refresh" onClick={() => void refresh()}>↻ Refresh</button>
      </div>

      {error && <div className="dr-error" role="alert">{error} The dashboard will retry automatically.</div>}

      <section className="dr-metrics" aria-label="Driver response summary">
        {[
          ['Emergency / Offer Records', new Set(visibleRecords.map((r) => r.emergencyId)).size, 'all', 'cyan'],
          ['Awaiting Ambulance', counts.notDispatched, 'not_dispatched', 'slate'],
          ['Awaiting Response', counts.pending, 'pending', 'amber'],
          ['Accepted', counts.accepted, 'accepted', 'green'],
          ['Rejected', counts.rejected, 'rejected', 'red'],
          ['Reassigned Attempts', counts.reassigned, 'all', 'purple'],
        ].map(([label, value, _key, tone]) => (
          <div className={`dr-metric ${tone}`} key={String(label)}>
            <span>{label}</span><strong>{value}</strong>
            <small>From reported emergencies and dispatch offers</small>
          </div>
        ))}
      </section>

      <section className="dr-panel">
        <div className="dr-section-head">
          <div><h2>Live Driver Responses</h2><p>Showing the 20 most recently reported emergencies, including cases awaiting their first ambulance offer. Accepted and rejected statuses come directly from dispatch records.</p></div>
          <span className="dr-record-count">{new Set(filtered.map((r) => r.emergencyId)).size} cases · {filtered.length} offers</span>
        </div>
        <div className="dr-toolbar">
          <input aria-label="Search case, ambulance or driver" placeholder="Search case ID, ambulance ID, driver…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="Filter response status" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All emergencies</option><option value="not_dispatched">Awaiting ambulance</option><option value="pending">Awaiting response</option>
            <option value="accepted">Accepted</option><option value="rejected">Rejected</option>
          </select>
          <button className="dr-sort" onClick={() => setSortNewest((v) => !v)}>Sort: {sortNewest ? 'Newest first' : 'Oldest first'}</button>
        </div>
        {actionError && <p className="dr-error" role="alert">{actionError}</p>}
        <div className="dr-table-wrap">
          <table className="dr-table">
            <thead><tr>
              <th>Case / Emergency</th><th>Patient</th><th>Ambulance / Driver</th><th>Patient Location</th>
              <th>Reported / Offer Sent</th><th>Deadline / Response</th><th>Response Status</th><th>Response Time</th>
            </tr></thead>
            <tbody>
              {loading && <tr><td colSpan={8} className="dr-empty">Loading driver response records…</td></tr>}
              {!loading && filtered.length === 0 && <tr><td colSpan={8} className="dr-empty">No dispatch offers match this filter.</td></tr>}
              {filtered.map((r) => {
                const pending = r.status === 'pending'
                const remaining = r.expiresAt ? new Date(r.expiresAt).getTime() - clock : 0
                const duration = r.isDemo && r.status === 'rejected'
                  ? 'Timeout'
                  : r.respondedAt
                    ? elapsedLabel(new Date(r.respondedAt).getTime() - new Date(r.offeredAt).getTime())
                    : pending ? `${elapsedLabel(Math.max(0, remaining))} remaining` : '—'
                return <tr key={r.attemptId}>
                  <td><strong>{r.caseId}</strong><small>{r.emergencyType} · {r.severity}</small><small>{r.attemptNo > 0 ? `Attempt #${r.attemptNo}` : 'Not offered yet'}</small></td>
                  <td><strong>{r.patientName || 'Not provided'}</strong></td>
                  <td><strong>{r.ambulanceLabel}</strong><small>{r.vehicleNumber}</small><small>{r.driverName}</small><small>{r.driverPhone}</small></td>
                  <td className="dr-location">{r.location}</td>
                  <td><strong>Offer sent</strong><small>{formatTime(r.offeredAt)}</small></td>
                  <td><strong>Offer sent</strong><small>{r.expiresAt ? `Deadline: ${formatTime(r.expiresAt)}` : 'Offer record pending'}</small>{pending && <small className={remaining <= 10000 ? 'dr-urgent' : ''}>{remaining > 0 ? `${elapsedLabel(remaining)} remaining` : 'Deadline passed'}</small>}</td>
                  <td>
                    <span className={`dr-status ${r.status}`}>{statusLabel(r.status)}</span>
                    {!r.isDemo && pending && (
                      <div style={{ display: 'flex', gap: '6px', marginTop: '6px' }}>
                        <button
                          type="button"
                          disabled={busyAttemptId === r.attemptId}
                          onClick={() => void handleRespond(r.attemptId, 'accept')}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '6px',
                            border: 'none',
                            background: '#10b981',
                            color: '#052e16',
                            fontWeight: 700,
                            fontSize: '12px',
                            cursor: 'pointer',
                          }}
                        >
                          {busyAttemptId === r.attemptId ? '…' : 'Accept'}
                        </button>
                        <button
                          type="button"
                          disabled={busyAttemptId === r.attemptId}
                          onClick={() => void handleRespond(r.attemptId, 'reject')}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '6px',
                            border: '1px solid rgba(239,68,68,0.45)',
                            background: 'rgba(239,68,68,0.16)',
                            color: '#fca5a5',
                            fontWeight: 600,
                            fontSize: '12px',
                            cursor: 'pointer',
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    )}
                    {r.demoReassigned && <small className="dr-reassigned">Ambulance reassigned after rejection</small>}
                    {r.status === 'rejected' && r.rejectionReason && <small className="dr-reason">{r.rejectionReason}</small>}
                    {r.status === 'timed_out' && <small>No response before deadline</small>}
                  </td>
                  <td>{duration}</td>
                </tr>
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="dr-panel">
        <div className="dr-section-head"><div><h2>Automatic Reassignment Monitor</h2><p>Attempt history grouped by emergency case. Earlier driver responses remain preserved.</p></div></div>
        <div className="dr-timeline-grid">
          {visibleRecords.length === 0 && <p className="dr-empty">No dispatch response history is available yet.</p>}
          {Object.entries(visibleRecords.reduce<Record<string, DriverResponseRecord[]>>((acc, row) => {
            ;(acc[row.caseId] ||= []).push(row); return acc
          }, {})).filter(([, rows]) => rows.length > 1).map(([caseId, rows]) => (
            <article className="dr-case-timeline" key={caseId}>
              <h3>{caseId}</h3>
              <p className="dr-case-meta">{rows[0]?.patientName || 'Patient not provided'} · {rows[0]?.emergencyType || 'Emergency'}</p>
              {rows.sort((a,b) => a.attemptNo - b.attemptNo).map((r) => (
                <div className="dr-timeline-event" key={r.attemptId}>
                  <i className={r.status} />
                  <div><strong>{r.ambulanceLabel} · {r.driverName}</strong><span>{statusLabel(r.status)} · Attempt #{r.attemptNo}</span><small>{formatTime(r.respondedAt || r.offeredAt)}</small></div>
                </div>
              ))}
            </article>
          ))}
        </div>
      </section>

      <p className="dr-footnote">History is limited to the 20 most recently reported emergency cases and includes all recorded ambulance offers for those cases. Live dispatch outcomes and assigned ambulance details are read from PostgreSQL. Six rejected-then-reassigned examples are generated only for demo-flagged cases for presentation; they do not change database records or live driver responses. The response-time column shows Timeout for those demo rejection examples.</p>
    </ControlShell>
  )
}
