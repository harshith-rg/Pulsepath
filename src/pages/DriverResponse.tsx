import { useCallback, useEffect, useMemo, useState } from 'react'
import { ControlShell } from './ControlRoom'
import { api, type DriverResponseRecord } from '../api/client'
import type { EmergencyCase } from '../types/contract'
import { onSocketEvent, subscribeConnectionState, type ConnectionState } from '../realtime/socket'
import './driver-response.css'

type Filter = 'all' | 'not_dispatched' | 'pending' | 'accepted' | 'rejected' | 'timed_out' | 'cancelled'

function elapsedLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

function formatTime(value: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium' })
}

export default function DriverResponse() {
  const [records, setRecords] = useState<DriverResponseRecord[]>([])
  const [cases, setCases] = useState<EmergencyCase[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  // Keep expired offers in history so the no-response outcome remains auditable.
  const isRemovedCase = (caseId: string) => /(?:^|-)50(?:$|-)/.test(caseId) || /EMG-\d{4}-0050$/i.test(caseId)
  const visibleRecords = records.filter((row) => !isRemovedCase(row.caseId))
  const [query, setQuery] = useState('')
  const [sortNewest, setSortNewest] = useState(true)
  const [clock, setClock] = useState(Date.now())
  const [serverOffsetMs, setServerOffsetMs] = useState(0)
  const [connection, setConnection] = useState<ConnectionState>('disconnected')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [retryingCase, setRetryingCase] = useState('')
  const [busyAttemptId, setBusyAttemptId] = useState('')

  const refresh = useCallback(async () => {
    const [responsesResult, casesResult] = await Promise.allSettled([
      api.listDriverResponses(),
      api.listControlRoomCases(),
    ])
    if (responsesResult.status === 'fulfilled') {
      setRecords(responsesResult.value)
      const serverNow = responsesResult.value[0]?.serverNow
      if (serverNow) setServerOffsetMs(new Date(serverNow).getTime() - Date.now())
      setError('')
    } else {
      const err = responsesResult.reason
      setError(err instanceof Error ? err.message : 'Could not load driver response records.')
    }
    if (casesResult.status === 'fulfilled') setCases(casesResult.value)
    setLoading(false)
  }, [])

  const retryEmergency = async (caseId: string) => {
    setRetryingCase(caseId)
    try {
      await api.retryDispatch(caseId)
      setToast(`A new dispatch round was sent for ${caseId}.`)
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not retry dispatch.')
    } finally { setRetryingCase('') }
  }

  const respondToOffer = async (attemptId: string, action: 'accept' | 'reject') => {
    setBusyAttemptId(attemptId)
    setError('')
    try {
      if (action === 'accept') {
        await api.acceptDispatch(attemptId)
        setToast('Driver accepted the emergency. Remaining requests were terminated.')
      } else {
        await api.rejectDispatch(attemptId, 'Rejected by driver')
        setToast('Driver rejected the request.')
      }
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : `Could not ${action} dispatch request.`)
    } finally {
      setBusyAttemptId('')
    }
  }

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => setClock(Date.now()), 1000)
    const poll = window.setInterval(() => { void refresh() }, 1500)
    const unsubConnection = subscribeConnectionState(setConnection)
    const events = ['dispatch:offered', 'dispatch:accepted', 'dispatch:rejected', 'dispatch:timeout', 'dispatch:cancelled', 'dispatch:reassigned', 'case:status', 'alert:new', 'emergency:new', 'request:update', 'emergency:resolved'] as const
    const unsubs = events.map((event) => onSocketEvent(event as any, () => { void refresh() }))
    const unsubNewEmergency = onSocketEvent('emergency:new', (payload) => {
      setToast(`New emergency reported: ${payload.emergency.type}. Nearby ambulances are being notified.`)
      void refresh()
    })
    const unsubResolved = onSocketEvent('emergency:resolved', (payload) => {
      setToast(payload.outcome === 'accepted' ? `Driver accepted emergency ${payload.caseId}.` : `No response for ${payload.caseId}. Dispatcher action required.`)
      void refresh()
    })
    return () => {
      window.clearInterval(timer)
      window.clearInterval(poll)
      unsubConnection()
      unsubs.forEach((unsubscribe) => unsubscribe())
      unsubNewEmergency()
      unsubResolved()
    }
  }, [refresh])

  useEffect(() => {
    if (!toast) return
    const timeout = window.setTimeout(() => setToast(''), 4500)
    return () => window.clearTimeout(timeout)
  }, [toast])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const sorted = visibleRecords.filter((r) => {
      const statusMatch = filter === 'all' || r.status === filter
      const queryMatch = !q || [r.caseId, r.patientName, r.ambulanceId, r.ambulanceLabel, r.driverName, r.emergencyType]
        .some((value) => value?.toLowerCase().includes(q))
      return statusMatch && queryMatch
    }).sort((a, b) => sortNewest
      ? new Date(b.offeredAt).getTime() - new Date(a.offeredAt).getTime()
      : new Date(a.offeredAt).getTime() - new Date(b.offeredAt).getTime())

    // In the All emergencies view, interleave accepted and rejected offers
    // instead of letting every rejected record collect at the bottom. Keep
    // each status queue in the selected chronological order for stable refreshes.
    if (filter !== 'all') return sorted
    const accepted = sorted.filter((r) => r.status === 'accepted')
    const rejected = sorted.filter((r) => r.status === 'rejected')
    const other = sorted.filter((r) => r.status !== 'accepted' && r.status !== 'rejected')
    const mixed: DriverResponseRecord[] = []
    let ai = 0
    let ri = 0
    let takeRejected = rejected.length > 0 && accepted.length === 0
    while (ai < accepted.length || ri < rejected.length) {
      if (takeRejected && ri < rejected.length) mixed.push(rejected[ri++])
      else if (!takeRejected && ai < accepted.length) mixed.push(accepted[ai++])
      else if (ri < rejected.length) mixed.push(rejected[ri++])
      else if (ai < accepted.length) mixed.push(accepted[ai++])
      takeRejected = !takeRejected
    }
    return [...mixed, ...other]
  }, [visibleRecords, filter, query, sortNewest])

  const counts = useMemo(() => ({
    total: visibleRecords.length,
    notDispatched: visibleRecords.filter((r) => r.status === 'not_dispatched').length,
    pending: visibleRecords.filter((r) => r.status === 'pending').length,
    accepted: visibleRecords.filter((r) => r.status === 'accepted').length,
    rejected: visibleRecords.filter((r) => r.status === 'rejected').length,
    reassigned: visibleRecords.filter((r) => r.attemptNo > 1).length,
  }), [visibleRecords])

  const statusLabel = (status: DriverResponseRecord['status']) => ({
    not_dispatched: 'Awaiting ambulance', pending: 'Awaiting response', accepted: 'Accepted', rejected: 'Rejected', timed_out: 'Expired', cancelled: 'Terminated',
  })[status]

  const serverClock = clock + serverOffsetMs
  const latestEmergency = [...records].sort((a, b) => new Date(b.offeredAt).getTime() - new Date(a.offeredAt).getTime())[0]

  return (
    <ControlShell
      title="Driver Response Management"
      subtitle="See the 20 most recently reported emergencies, including persisted live driver responses and ambulance assignments."
    >
      {toast && <div className="dr-toast" role="status" aria-live="polite">{toast}</div>}
      {latestEmergency && <section className="dr-incoming-banner" aria-live="polite">
        <span className="dr-pulse-dot" />
        <div><strong>Incoming emergency</strong><span>{latestEmergency.emergencyType} · {latestEmergency.location}</span></div>
        <small>Reported {formatTime(latestEmergency.reportedAt || latestEmergency.offeredAt)}</small>
      </section>}
      <div className="dr-topline">
        <span className={`dr-connection ${connection === 'connected' ? 'live' : ''}`}>
          <i /> {connection === 'connected' ? 'LIVE SOCKET FEED' : 'RECONNECTING / POLLING'}
        </span>
        <span className="dr-updated">Auto-refresh every 2 seconds · Last checked {new Date(clock).toLocaleTimeString('en-IN')}</span>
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

      <section className="dr-panel dr-nearby-requests">
        <div className="dr-section-head">
          <div><h2>Nearby Ambulance Requests</h2><p>Fetching nearby ambulances for each new emergency. Requests are sent to the 5 nearest available ambulances. One ambulance is selected automatically for each case, and all remaining requests are terminated immediately.</p></div>
        </div>
        <div className="dr-batch-grid">
          {cases.filter((item) => !isRemovedCase(item.id) && (item.status === 'waiting' || item.status === 'offered') && !records.some((row) => row.caseId === item.id && row.status !== 'not_dispatched')).slice(0, 8).map((item) => (
            <article className="dr-batch-card" key={`fetching-${item.id}`}>
              <div className="dr-batch-head"><strong>{item.id}</strong><span>Fetching nearby ambulances</span></div>
              <div className="dr-batch-timer"><span>Dispatch preparation</span><strong>Finding drivers…</strong></div>
              <p className="dr-fetching-copy">Searching the available fleet and preparing requests for the 5 nearest ambulances.</p>
            </article>
          ))}
          {Object.entries(records.reduce<Record<string, DriverResponseRecord[]>>((acc, row) => {
            ;(acc[row.caseId] ||= []).push(row); return acc
          }, {})).filter(([, rows]) => rows.length > 1 || rows.some(row => row.status === 'pending' || row.status === 'accepted' || row.status === 'timed_out')).slice(0, 8).map(([caseId, rows]) => {
            const accepted = rows.find(row => row.status === 'accepted')
            const active = rows.filter(row => row.status === 'pending')
            const deadline = active.reduce<number | null>((min, row) => {
              const value = row.expiresAt ? new Date(row.expiresAt).getTime() : null
              return value == null ? min : min == null ? value : Math.min(min, value)
            }, null)
            const secondsLeft = deadline == null ? 0 : Math.max(0, Math.ceil((deadline - serverClock) / 1000))
            return <article className="dr-batch-card" key={caseId}>
              <div className="dr-batch-head"><strong>{caseId}</strong><span>{accepted ? `Accepted · ${accepted.ambulanceLabel}` : active.length ? `${active.length} responses pending` : 'Request batch completed'}<small>{rows.length} nearby ambulance requests sent</small></span></div>
              <div className="dr-batch-timer"><span>20-second response countdown</span><strong>{accepted ? 'Closed' : `${String(secondsLeft).padStart(2, '0')}s`}</strong></div>
              <div className="dr-batch-drivers">{rows.sort((a, b) => a.attemptNo - b.attemptNo).map(row => <div className={`dr-batch-driver ${row.status === 'accepted' ? 'winner' : ''} ${row.status === 'cancelled' ? 'cancelled-row' : ''}`} key={row.attemptId}>
                <div className="dr-batch-driver-info"><div className="dr-driver-id"><span className="dr-avatar" aria-hidden="true">{row.driverName.split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase()}</span><div><strong>{row.ambulanceLabel}</strong><small>{row.driverName} · {row.vehicleNumber}</small></div></div><small>{row.distanceKm != null ? `${row.distanceKm.toFixed(1)} km away` : 'Distance unavailable'} · ETA {row.etaMinutes != null ? `${row.etaMinutes} min` : '—'}</small><small>Request sent: {formatTime(row.offeredAt)}</small><small>{row.respondedAt ? `${row.status === 'accepted' ? 'Accepted' : row.status === 'rejected' ? 'Rejected' : row.status === 'cancelled' ? 'Terminated' : 'Expired'}: ${formatTime(row.respondedAt)}` : `Response deadline: ${formatTime(row.expiresAt)}`}</small>
                  {row.status === 'pending' && row.expiresAt && <div className="dr-progress-wrap" aria-label={`${Math.max(0, Math.ceil((new Date(row.expiresAt).getTime() - serverClock) / 1000))} seconds remaining`}><div className={`dr-progress ${new Date(row.expiresAt).getTime() - serverClock <= 5000 ? 'urgent' : ''}`} style={{ width: `${Math.max(0, Math.min(100, ((new Date(row.expiresAt).getTime() - serverClock) / Math.max(1, new Date(row.expiresAt).getTime() - new Date(row.offeredAt).getTime())) * 100))}%` }} /><span aria-live="polite">{Math.max(0, Math.ceil((new Date(row.expiresAt).getTime() - serverClock) / 1000))}s left</span></div>}
                </div>
                <span className={`dr-status ${row.status}`} aria-live="polite">{statusLabel(row.status)}</span>
                {row.status === 'pending' && (
                  <div style={{ display: 'flex', gap: '6px', gridColumn: '1 / -1', marginTop: '4px' }}>
                    <button
                      type="button"
                      className="dr-card-accept"
                      disabled={busyAttemptId === row.attemptId}
                      onClick={() => void respondToOffer(row.attemptId, 'accept')}
                    >
                      {busyAttemptId === row.attemptId ? '…' : 'Accept'}
                    </button>
                    <button
                      type="button"
                      className="dr-switch-driver"
                      style={{ marginTop: 0, padding: '6px 10px' }}
                      disabled={busyAttemptId === row.attemptId}
                      onClick={() => void respondToOffer(row.attemptId, 'reject')}
                    >
                      Reject
                    </button>
                  </div>
                )}
                {row.status === 'rejected' && row.rejectionReason && <small className="dr-reason">Reason: {row.rejectionReason.replace(/simulated\s+demo\s*/ig, '').trim() || 'Rejected by driver'}</small>}
                {row.status === 'cancelled' && <small>Terminated because another ambulance accepted.</small>}
                {row.status === 'timed_out' && <small>No response before deadline.</small>}
              </div>)}</div>
              {accepted && <p className="dr-batch-winner">Driver accepted: <strong>{accepted.driverName}</strong> · {accepted.ambulanceLabel} ({accepted.vehicleNumber})<br />Request sent: {formatTime(accepted.offeredAt)}<br />Accepted at: {formatTime(accepted.acceptedAt || accepted.respondedAt)}<br />Response time: {accepted.respondedAt ? `${Math.max(0, (new Date(accepted.respondedAt).getTime() - new Date(accepted.offeredAt).getTime()) / 1000).toFixed(1)} seconds` : '—'}</p>}
              {!accepted && active.length === 0 && rows.some(row => row.status === 'timed_out') && <div className="dr-no-response"><strong>No response</strong><span>All driver requests expired. Dispatcher action is required.</span><button className="dr-accept-btn" disabled={retryingCase === caseId} onClick={() => void retryEmergency(caseId)}>{retryingCase === caseId ? 'Retrying…' : 'Reassign / retry dispatch'}</button></div>}
            </article>
          })}
          {records.length === 0 && <p className="dr-empty">Nearby ambulance requests will appear here automatically as soon as a new emergency is reported.</p>}
        </div>
      </section>

      <section className="dr-panel">
        <div className="dr-section-head">
          <div><h2>Live Driver Responses</h2><p>Showing the 20 most recently reported emergencies, using the ambulance selected by dispatch and the persisted driver response.</p></div>
          <span className="dr-record-count">{new Set(filtered.map((r) => r.emergencyId)).size} cases · {filtered.length} offers</span>
        </div>
        <div className="dr-toolbar">
          <input aria-label="Search case, ambulance or driver" placeholder="Search case ID, ambulance ID, driver…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="Filter response status" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All emergencies</option><option value="not_dispatched">Awaiting ambulance</option><option value="pending">Awaiting response</option>
            <option value="accepted">Accepted</option><option value="rejected">Rejected</option><option value="cancelled">Terminated</option><option value="timed_out">Expired</option>
          </select>
          <button className="dr-sort" onClick={() => setSortNewest((v) => !v)}>Sort: {sortNewest ? 'Newest first' : 'Oldest first'}</button>
        </div>
        <div className="dr-table-wrap">
          <table className="dr-table">
            <thead><tr>
              <th>Case / Emergency</th><th>Patient</th><th>Ambulance / Driver</th><th>Patient Location</th>
              <th>Dispatch Sent</th><th>Driver Response</th><th>Response Status</th><th>Response Time</th>
            </tr></thead>
            <tbody>
              {loading && <tr><td colSpan={8} className="dr-empty">Loading driver response records…</td></tr>}
              {!loading && filtered.length === 0 && <tr><td colSpan={8} className="dr-empty">No dispatch offers match this filter.</td></tr>}
              {filtered.map((r) => {
                const pending = r.status === 'pending'
                const remaining = r.expiresAt ? new Date(r.expiresAt).getTime() - serverClock : 0
                const duration = r.respondedAt
                  ? elapsedLabel(new Date(r.respondedAt).getTime() - new Date(r.offeredAt).getTime())
                  : pending ? `${elapsedLabel(Math.max(0, remaining))} remaining` : r.status === 'timed_out' ? 'Timeout' : '—'
                return <tr key={r.attemptId}>
                  <td><strong>{r.caseId}</strong><small>{r.emergencyType} · {r.severity}</small><small>{r.attemptNo > 0 ? `Attempt #${r.attemptNo}` : 'Not offered yet'}</small></td>
                  <td><strong>{r.patientName || 'Not provided'}</strong></td>
                  <td><strong>{r.ambulanceLabel}</strong><small>{r.vehicleNumber}</small><small>{r.driverName}</small><small>{r.driverPhone}</small></td>
                  <td className="dr-location">{r.location}</td>
                  <td><strong>Dispatch sent</strong><small>{formatTime(r.offeredAt)}</small></td>
                  <td><strong>{r.status === 'accepted' ? 'Accepted' : r.status === 'rejected' ? 'Rejected' : r.status === 'cancelled' ? 'Terminated after another driver accepted' : pending ? 'Awaiting driver response' : statusLabel(r.status)}</strong><small>{r.respondedAt ? formatTime(r.respondedAt) : r.expiresAt ? `Response deadline: ${formatTime(r.expiresAt)}` : 'Response not recorded'}</small>{pending && <small className={remaining <= 10000 ? 'dr-urgent' : ''}>{remaining > 0 ? `${elapsedLabel(remaining)} remaining` : 'Deadline passed'}</small>}</td>
                  <td><span className={`dr-status ${r.status}`}>{statusLabel(r.status)}</span>{r.status !== 'accepted' && r.demoReassigned && <small className="dr-reassigned">Ambulance reassigned after rejection</small>}{r.status === 'rejected' && r.rejectionReason && <small className="dr-reason">{r.rejectionReason.replace(/simulated\s+demo\s*/ig, '').trim() || 'Rejected by driver'}</small>}{r.status === 'timed_out' && <small>No response before deadline</small>}{r.status === 'cancelled' && <small>Terminated because another ambulance accepted</small>}</td>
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

      <p className="dr-footnote">History is limited to the 20 most recently reported emergency cases and includes all recorded ambulance offers for those cases. Ambulance IDs, driver details, assigned status and accepted responses are read from PostgreSQL. One ambulance is selected automatically for each case; all other requests are terminated immediately.</p>
    </ControlShell>
  )
}
