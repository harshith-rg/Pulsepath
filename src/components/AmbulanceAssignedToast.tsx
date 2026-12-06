import { useEffect, useRef, useState } from 'react'
import { onSocketEvent } from '../realtime/socket'
import { api } from '../api/client'
import './AmbulanceAssignedToast.css'

interface AssignedToastItem {
  id: string
  caseId: string
  ambulanceId: string
  ambulanceLabel: string
  vehicleNumber: string | null
  driverName: string
  driverId: string | null
  driverPhone: string | null
  emergencyType: string | null
  severity: string | null
  assignedAt: string
}

const TOAST_DURATION_MS = 12000

export default function AmbulanceAssignedToast() {
  const [toasts, setToasts] = useState<AssignedToastItem[]>([])
  const timers = useRef<Map<string, number>>(new Map())
  const recentCaseTimestamps = useRef<Map<string, number>>(new Map())

  const dismiss = (id: string) => {
    const t = timers.current.get(id)
    if (t !== undefined) window.clearTimeout(t)
    timers.current.delete(id)
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }

  useEffect(() => {
    const pushToast = (item: AssignedToastItem) => {
      const now = Date.now()
      const lastShown = recentCaseTimestamps.current.get(item.caseId) ?? 0
      if (now - lastShown < 5000) return
      recentCaseTimestamps.current.set(item.caseId, now)

      setToasts((prev) => [item, ...prev].slice(0, 3))
      const timer = window.setTimeout(() => {
        timers.current.delete(item.id)
        setToasts((prev) => prev.filter((entry) => entry.id !== item.id))
      }, TOAST_DURATION_MS)
      timers.current.set(item.id, timer)
    }

    const unsubAccepted = onSocketEvent('dispatch:accepted', async (payload) => {
      const id = `${payload.attemptId}-${Date.now()}`

      let ambulanceLabel = payload.ambulanceLabel || payload.ambulanceId
      let vehicleNumber = payload.vehicleNumber ?? null
      let driverName = payload.driverName || ''
      let driverPhone = payload.driverPhone ?? null
      let emergencyType = payload.emergencyType ?? null
      let severity = payload.severity ?? null

      if (!payload.ambulanceLabel || (!driverName && !driverPhone)) {
        try {
          const detail = await api.getControlRoomCase(payload.caseId)
          if (detail.ambulance) {
            ambulanceLabel = detail.ambulance.label || ambulanceLabel
            vehicleNumber = detail.ambulance.vehicleNumber ?? vehicleNumber
            driverName = detail.ambulance.driverFirstName || driverName
          }
          emergencyType = detail.type ?? emergencyType
          severity = detail.severity ?? severity
        } catch {
          // Use socket payload fields directly if detail fetch fails
        }
      }

      pushToast({
        id,
        caseId: payload.caseId,
        ambulanceId: payload.ambulanceId,
        ambulanceLabel,
        vehicleNumber,
        driverName: driverName || 'Assigned Driver',
        driverId: payload.driverId ?? null,
        driverPhone,
        emergencyType,
        severity,
        assignedAt: new Date().toLocaleTimeString('en-IN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      })
    })

    const unsubStatus = onSocketEvent('case:status', async (payload) => {
      if (payload.status !== 'assigned') return
      try {
        const detail = await api.getControlRoomCase(payload.caseId)
        if (!detail.ambulance) return
        pushToast({
          id: `status-${payload.caseId}-${Date.now()}`,
          caseId: payload.caseId,
          ambulanceId: detail.ambulance.id,
          ambulanceLabel: detail.ambulance.label || detail.ambulance.id,
          vehicleNumber: detail.ambulance.vehicleNumber ?? null,
          driverName: detail.ambulance.driverFirstName || 'Assigned Driver',
          driverId: null,
          driverPhone: null,
          emergencyType: detail.type ?? null,
          severity: detail.severity ?? null,
          assignedAt: new Date().toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        })
      } catch {
        // Ignore if case detail lookup fails
      }
    })

    return () => {
      unsubAccepted()
      unsubStatus()
      timers.current.forEach((t) => window.clearTimeout(t))
      timers.current.clear()
    }
  }, [])

  if (toasts.length === 0) return null

  return (
    <aside
      className="af-glass-toast-stack"
      aria-live="polite"
      aria-label="Ambulance assignment notifications"
    >
      {toasts.map((toast) => (
        <section key={toast.id} className="af-glass-toast" role="status">
          <div className="af-glass-toast-sheen" aria-hidden="true" />
          <header className="af-glass-toast-head">
            <span className="af-glass-pill">
              <span className="af-glass-dot" />
              AMBULANCE ASSIGNED
            </span>
            <div className="af-glass-head-right">
              <span className="af-glass-time">{toast.assignedAt}</span>
              <button
                type="button"
                className="af-glass-close"
                onClick={() => dismiss(toast.id)}
                aria-label="Dismiss notification"
              >
                ×
              </button>
            </div>
          </header>

          <div className="af-glass-case-line">
            <strong>{toast.caseId}</strong>
            {toast.emergencyType && (
              <span className="af-glass-case-type">
                {toast.emergencyType.replace(/_/g, ' ').toUpperCase()}
                {toast.severity ? ` · ${toast.severity.toUpperCase()}` : ''}
              </span>
            )}
          </div>

          <div className="af-glass-grid">
            <div className="af-glass-field">
              <span className="af-glass-label">AMBULANCE ID</span>
              <strong className="af-glass-value">
                {toast.ambulanceLabel}
                {toast.vehicleNumber ? ` (${toast.vehicleNumber})` : ''}
              </strong>
            </div>

            <div className="af-glass-field">
              <span className="af-glass-label">DRIVER</span>
              <strong className="af-glass-value">
                {toast.driverName}
                {toast.driverId ? ` · #${toast.driverId.slice(0, 8)}` : ''}
              </strong>
            </div>

            <div className="af-glass-field af-glass-field-full">
              <span className="af-glass-label">CONTACT NUMBER</span>
              {toast.driverPhone ? (
                <a className="af-glass-phone" href={`tel:${toast.driverPhone}`}>
                  {toast.driverPhone}
                </a>
              ) : (
                <strong className="af-glass-value">Not available</strong>
              )}
            </div>
          </div>

          <div className="af-glass-progress" aria-hidden="true">
            <span className="af-glass-progress-bar" />
          </div>
        </section>
      ))}
    </aside>
  )
}
