import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ControlShell } from './ControlRoom'
import { api, type HospitalPreAlert } from '../api/client'
import { getSocket } from '../realtime/socket'
import './pre-alerts.css'

type Filter = 'All' | 'Sent' | 'Acknowledged' | 'Pending Acknowledgement'
const formatTime = (value: string) => new Date(value).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
const severityLabel = (value: string) => value ? value.charAt(0).toUpperCase() + value.slice(1).toLowerCase() : 'Not specified'

export default function PreAlerts() {
  const navigate = useNavigate()
  const [records, setRecords] = useState<HospitalPreAlert[]>([])
  const [filter, setFilter] = useState<Filter>('All')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [ackNotice, setAckNotice] = useState('')

  const refresh = useCallback(async () => {
    try {
      const rows = await api.listPreAlerts()
      setRecords(rows)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load hospital pre-alerts.')
    } finally { setLoading(false) }
  }, [])

  useEffect(() => {
    void refresh()
    const socket = getSocket(null)
    const onNewAlert = (payload: { type?: string }) => {
      if (payload?.type === 'hospital') void refresh()
    }
    socket.on('alert:new', onNewAlert)
    socket.on('connect', refresh)
    const timer = window.setInterval(() => { void refresh() }, 10000)
    return () => {
      socket.off('alert:new', onNewAlert)
      socket.off('connect', refresh)
      window.clearInterval(timer)
    }
  }, [refresh])

  const visible = useMemo(() => records.filter(record =>
    filter === 'All' || filter === 'Sent' ||
    (filter === 'Acknowledged' && record.acknowledged) ||
    (filter === 'Pending Acknowledgement' && !record.acknowledged)
  ), [records, filter])

  const markAcknowledged = async (record: HospitalPreAlert) => {
    try {
      await api.acknowledgeAlert(record.id)
      setRecords(current => current.map(item => item.id === record.id ? { ...item, acknowledged: true } : item))
      setAckNotice(`Acknowledged by ${record.hospitalName} — redirecting to Live Tracking…`)
      window.setTimeout(() => {
        navigate(
          `/hospital-routing?caseId=${encodeURIComponent(record.caseCode)}&hospital=${encodeURIComponent(record.hospitalName)}&liveTracking=1`
        )
      }, 900)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not acknowledge this pre-alert.')
    }
  }

  return (
    <ControlShell title="Pre-alert" subtitle="Live hospital pre-alerts created by the backend immediately after ambulance assignment and hospital selection.">
      <section className="pa-metrics">
        <div className="pa-metric"><span>Total pre-alerts</span><strong>{records.length}</strong></div>
        <div className="pa-metric"><span>Sent</span><strong>{records.length}</strong></div>
        <div className="pa-metric"><span>Acknowledged</span><strong>{records.filter(r => r.acknowledged).length}</strong></div>
        <div className="pa-metric"><span>Awaiting acknowledgement</span><strong>{records.filter(r => !r.acknowledged).length}</strong></div>
      </section>

      <section className="pa-register">
        <div className="pa-register-heading">
          <div><h2>Pre-alert transmission register</h2><p>Alerts are saved by the backend and pushed to this page in real time when dispatch is confirmed.</p></div>
          <button type="button" className="pa-refresh" onClick={() => void refresh()}>↻ Refresh</button>
        </div>
        <div className="pa-filters" role="group" aria-label="Filter pre-alerts">
          {(['All', 'Sent', 'Acknowledged', 'Pending Acknowledgement'] as Filter[]).map(item => <button key={item} type="button" className={filter === item ? 'active' : ''} onClick={() => setFilter(item)}>{item}</button>)}
        </div>
        {error && <p className="pa-empty" role="alert">{error}</p>}
        {ackNotice && (
          <p
            className="pa-empty"
            role="status"
            style={{ color: '#10b981', fontWeight: 700, background: 'rgba(16,185,129,0.12)', borderRadius: '10px', padding: '10px 14px', marginBottom: '12px' }}
          >
            ✓ {ackNotice}
          </p>
        )}
        {loading ? <p className="pa-empty">Loading pre-alerts…</p> : visible.length === 0 ? <p className="pa-empty">{records.length === 0 ? 'No pre-alerts yet. A pre-alert will appear here immediately after an ambulance is assigned and a hospital is selected.' : 'No records match this filter.'}</p> : (
          <div className="pa-list">
            {visible.map(record => {
              const arrival = new Date(new Date(record.createdAt).getTime() + record.etaMinutes * 60000)
              const eta = Math.max(0, Math.ceil((arrival.getTime() - Date.now()) / 60000))
              return <article className="pa-card" key={record.id}>
                <div className="pa-card-top">
                  <div><small className="pa-eyebrow">HOSPITAL PRE-ALERT · {record.caseCode}</small><h3>Alert sent to: {record.hospitalName}</h3><p className="pa-case-id">Case {record.caseCode}</p></div>
                  <span className={`pa-status ${record.acknowledged ? 'ack' : ''}`}>● {record.acknowledged ? 'ACKNOWLEDGED' : 'PRE-ALERT SENT'}</span>
                </div>
                <div className="pa-facts">
                  <div><small>EMERGENCY CATEGORY</small><strong>{record.emergencyType}</strong></div>
                  <div><small>SEVERITY</small><strong className={`pa-severity ${record.severity.toLowerCase()}`}>{severityLabel(record.severity)}</strong></div>
                  <div><small>PATIENT / CALLER</small><strong>{record.patientName || 'Not provided'}</strong></div>
                  <div><small>CONTACT</small><strong>{record.patientPhone || 'Not provided'}</strong></div>
                  <div><small>INCOMING-CASE DETAILS</small><strong>{record.description || 'No additional details provided'}</strong></div>
                  <div><small>ESTIMATED ARRIVAL</small><strong>{record.etaMinutes ? `${eta} min · ${formatTime(arrival.toISOString())}` : 'ETA unavailable'}</strong></div>
                  <div><small>AMBULANCE</small><strong>{record.ambulanceLabel} · {record.ambulanceVehicleNumber || 'Vehicle number unavailable'}</strong></div>
                  <div><small>HOSPITAL CONTACT</small><strong>{record.hospitalPhone || 'Not provided'}</strong></div>
                  <div className="pa-wide"><small>PICKUP LOCATION</small><strong>{record.pickupAddress || `GPS ${record.pickupLat.toFixed(5)}, ${record.pickupLng.toFixed(5)}`}</strong></div>
                  <div className="pa-wide"><small>HOSPITAL DESTINATION</small><strong>{record.hospitalName} · {record.hospitalAddress || 'Address unavailable'}</strong></div>
                </div>
                <div className="pa-card-footer"><span>Pre-alert generated {new Date(record.createdAt).toLocaleString('en-IN')}</span>{!record.acknowledged ? <button type="button" onClick={() => void markAcknowledged(record)}>Acknowledge</button> : <button type="button" onClick={() => navigate(`/hospital-routing?caseId=${encodeURIComponent(record.caseCode)}&hospital=${encodeURIComponent(record.hospitalName)}&liveTracking=1`)}>Open Live Tracking →</button>}</div>
                <p className="pa-demo-note">Pre-alert saved in the AidFlow backend and delivered to the Control Room in real time. External hospital notification requires a connected hospital endpoint.</p>
              </article>
            })}
          </div>
        )}
      </section>
    </ControlShell>
  )
}
