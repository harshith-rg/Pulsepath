import { useEffect, useState } from 'react'
import { api, type HospitalNeed, type HospitalRecommendationResult } from '../api/client'
import type { LatLng, Severity } from '../types/contract'

const CAPABILITY_OPTIONS: Array<{ id: HospitalNeed; label: string }> = [
  { id: 'ICU', label: 'Intensive care (ICU)' },
  { id: 'TRAUMA', label: 'Trauma surgery' },
  { id: 'CARDIAC', label: 'Cardiac / cath lab' },
  { id: 'NEURO', label: 'Neuro / stroke' },
  { id: 'MATERNITY', label: 'Maternity' },
  { id: 'PAEDIATRIC', label: 'Paediatric' },
  { id: 'GENERAL', label: 'General medicine' },
]

export function defaultNeedsForCase(
  emergencyType?: string,
  severity?: string,
  description?: string,
): HospitalNeed[] {
  const needs = new Set<HospitalNeed>()
  const type = (emergencyType || '').toLowerCase()
  const sev = (severity || '').toLowerCase()
  const desc = (description || '').toLowerCase()

  if (sev === 'critical') needs.add('ICU')

  switch (type) {
    case 'cardiac':
      needs.add('CARDIAC')
      needs.add('ICU')
      break
    case 'stroke':
      needs.add('NEURO')
      needs.add('ICU')
      break
    case 'breathing':
      needs.add('ICU')
      needs.add('GENERAL')
      break
    case 'poisoning':
      needs.add('ICU')
      needs.add('GENERAL')
      break
    case 'trauma':
    case 'accident':
    case 'fracture':
    case 'fire':
    case 'burn':
      needs.add('TRAUMA')
      if (sev === 'high' || sev === 'critical') needs.add('ICU')
      break
    default:
      break
  }

  // Also infer capabilities from AI Call special context / description
  if (/\b(heart attack|chest pain|cardiac|angina|arrhythmia)\b/.test(desc)) {
    needs.add('CARDIAC')
    needs.add('ICU')
  }
  if (/\b(stroke|face droop|slurred speech|neuro|seizure|paralysis)\b/.test(desc)) {
    needs.add('NEURO')
    needs.add('ICU')
  }
  if (/\b(breath|respirat|asthma|choking|oxygen|unconscious|not breathing)\b/.test(desc)) {
    needs.add('ICU')
  }
  if (/\b(accident|trauma|bleed|fracture|fall|burn|fire|injury|crash)\b/.test(desc)) {
    needs.add('TRAUMA')
  }
  if (/\b(pregnan|matern|labor|labour|delivery|obstetric)\b/.test(desc)) {
    needs.add('MATERNITY')
  }
  if (/\b(paediatric|pediatric|child|infant|baby|newborn|kid)\b/.test(desc)) {
    needs.add('PAEDIATRIC')
  }

  if (needs.size === 0) {
    needs.add('GENERAL')
  }
  return Array.from(needs)
}

interface HospitalRecommendationPanelProps {
  caseId: string
  pickup: LatLng
  emergencyType?: string
  severity?: string
  onRecommendationReady?: (result: HospitalRecommendationResult) => void
}

function normalizeSeverity(sev?: string): Severity {
  const lower = (sev || '').toLowerCase()
  if (lower === 'critical') return 'critical'
  if (lower === 'high') return 'high'
  return 'medium'
}

export default function HospitalRecommendationPanel({
  caseId,
  pickup,
  emergencyType,
  severity,
  onRecommendationReady,
}: HospitalRecommendationPanelProps) {
  const [needs, setNeeds] = useState<HospitalNeed[]>(() => defaultNeedsForCase(emergencyType, severity))
  const [maxAlternatives, setMaxAlternatives] = useState<number>(3)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<HospitalRecommendationResult | null>(null)

  const runRecommendation = async (selectedNeeds: HospitalNeed[], alts: number) => {
    setLoading(true)
    setError(null)
    try {
      const data = await api.recommendHospitalWithRoute({
        caseId,
        pickup,
        emergencyType,
        severity: normalizeSeverity(severity),
        needs: selectedNeeds,
        maxAlternatives: alts,
      })
      setResult(data)
      onRecommendationReady?.(data)
    } catch (err: any) {
      setError(err?.message || 'Could not calculate hospital recommendation.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const initial = defaultNeedsForCase(emergencyType, severity)
    setNeeds(initial)
    void runRecommendation(initial, maxAlternatives)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, pickup.lat, pickup.lng, emergencyType, severity])

  const toggleNeed = (need: HospitalNeed) => {
    setNeeds((prev) => (prev.includes(need) ? prev.filter((n) => n !== need) : [...prev, need]))
  }

  return (
    <div
      style={{
        marginTop: '12px',
        padding: '14px',
        borderRadius: '12px',
        background: 'rgba(15, 23, 42, 0.72)',
        border: '1px solid rgba(148, 163, 184, 0.22)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
        <div>
          <strong style={{ fontSize: '0.95rem', color: '#f8fafc' }}>
            Hospital Capabilities &amp; Shortest-Path Recommendation
          </strong>
          <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
            {result ? `Engine: ${result.source} · Estimated ETA (no live traffic)` : 'Select required capabilities for this emergency'}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label style={{ fontSize: '0.78rem', color: '#cbd5e1' }}>
            Alternatives:{' '}
            <select
              value={maxAlternatives}
              onChange={(e) => setMaxAlternatives(Number(e.target.value))}
              style={{
                background: '#1e293b',
                color: '#f8fafc',
                border: '1px solid rgba(148,163,184,0.35)',
                borderRadius: '6px',
                padding: '2px 6px',
              }}
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>
          <button
            type="button"
            className="cr-primary"
            disabled={loading}
            onClick={() => void runRecommendation(needs, maxAlternatives)}
            style={{ padding: '6px 12px', fontSize: '0.8rem' }}
          >
            {loading ? 'Calculating...' : 'Find Hospital & Route'}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
        {CAPABILITY_OPTIONS.map((cap) => {
          const active = needs.includes(cap.id)
          return (
            <button
              key={cap.id}
              type="button"
              onClick={() => toggleNeed(cap.id)}
              style={{
                padding: '4px 10px',
                borderRadius: '999px',
                fontSize: '0.76rem',
                cursor: 'pointer',
                border: active ? '1px solid #8b5cf6' : '1px solid rgba(148,163,184,0.3)',
                background: active ? 'rgba(139, 92, 246, 0.22)' : 'rgba(30, 41, 59, 0.7)',
                color: active ? '#ede9fe' : '#cbd5e1',
              }}
            >
              {active ? '✓ ' : ''}{cap.label}
            </button>
          )
        })}
      </div>

      {error && (
        <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'rgba(239, 68, 68, 0.14)', color: '#fca5a5', fontSize: '0.82rem', marginBottom: '10px' }}>
          {error}
        </div>
      )}

      {result && (
        <div style={{ display: 'grid', gap: '10px' }}>
          <div
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              background: 'rgba(16, 185, 129, 0.1)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.05em', color: '#34d399' }}>
                RECOMMENDED HOSPITAL
              </span>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#e2e8f0' }}>
                {result.recommended.etaMin} min ETA · {result.recommended.distanceKm} km
              </span>
            </div>
            <div style={{ fontSize: '0.96rem', fontWeight: 700, color: '#f8fafc', marginTop: '3px' }}>
              {result.recommended.name}
            </div>
            <div style={{ fontSize: '0.8rem', color: '#cbd5e1', marginTop: '2px' }}>
              {result.recommended.reason}
            </div>
            {result.recommended.bedDataStale && (
              <div style={{ fontSize: '0.74rem', color: '#fbbf24', marginTop: '4px' }}>
                ⚠ Bed telemetry may be outdated (older than 60 min)
              </div>
            )}
          </div>

          {result.alternatives.length > 0 && (
            <div>
              <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#94a3b8', marginBottom: '6px' }}>
                ALTERNATIVE HOSPITALS ({result.alternatives.length})
              </div>
              <div style={{ display: 'grid', gap: '6px' }}>
                {result.alternatives.map((alt) => (
                  <div
                    key={alt.hospitalId}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      background: 'rgba(30, 41, 59, 0.65)',
                      border: '1px solid rgba(148, 163, 184, 0.2)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#f1f5f9' }}>{alt.name}</div>
                      <div style={{ fontSize: '0.76rem', color: '#94a3b8' }}>{alt.reason}</div>
                    </div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#cbd5e1', whiteSpace: 'nowrap' }}>
                      {alt.etaMin} min · {alt.distanceKm} km
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
