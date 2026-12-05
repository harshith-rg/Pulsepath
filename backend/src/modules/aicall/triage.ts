export type TriageLabel = 'critical' | 'high' | 'moderate' | 'low'
export interface TriageInput {
  type: string; conscious?: boolean; breathing?: boolean; patientCount?: number
  bleeding?: boolean; chestPain?: boolean; ageBand?: string; timeOfDay?: number
}
export interface TriageResult { label: TriageLabel; confidence: number; probabilities: Record<TriageLabel, number>; featureImportances?: Record<string, number>; source: 'ml-service' | 'rule-fallback' }

export function ruleTriage(input: TriageInput): TriageResult {
  let score = 0
  if (input.conscious === false) score += 5
  if (input.breathing === false) score += 6
  if (input.bleeding) score += 3
  if (input.chestPain || input.type === 'cardiac' || input.type === 'stroke' || input.type === 'fire') score += 4
  if (input.type === 'breathing') score += 4
  if (input.type === 'accident' || input.type === 'trauma' || input.type === 'poisoning') score += 3
  if ((input.patientCount ?? 1) > 1) score += 1
  const label: TriageLabel = score >= 8 ? 'critical' : score >= 5 ? 'high' : score >= 2 ? 'moderate' : 'low'
  const probabilities: Record<TriageLabel, number> = { critical: .05, high: .1, moderate: .65, low: .2 }
  probabilities[label] = .75
  const rest = (1 - .75) / 3
  for (const key of Object.keys(probabilities) as TriageLabel[]) if (key !== label) probabilities[key] = rest
  return { label, confidence: .75, probabilities, source: 'rule-fallback' }
}
// If the optional ML triage service is not running, every call used to wait out the full timeout
// (a refused localhost connection can itself take ~1-2 s on Windows). Remember the failure and use the
// instant rule-based triage for a while instead of paying that delay on every emergency.
let mlTriageDownUntil = 0
const ML_TRIAGE_TIMEOUT_MS = 400
const ML_TRIAGE_RETRY_AFTER_MS = 60_000

export async function triage(input: TriageInput): Promise<TriageResult> {
  if (Date.now() < mlTriageDownUntil) return ruleTriage(input)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), ML_TRIAGE_TIMEOUT_MS)
  try {
    const response = await fetch(`${process.env.TRIAGE_SERVICE_URL ?? 'http://127.0.0.1:8100'}/triage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: controller.signal,
    })
    if (!response.ok) throw new Error(`Triage service returned ${response.status}`)
    const data = await response.json() as Omit<TriageResult, 'source'>
    mlTriageDownUntil = 0
    return { ...data, source: 'ml-service' }
  } catch {
    mlTriageDownUntil = Date.now() + ML_TRIAGE_RETRY_AFTER_MS
    return ruleTriage(input)
  } finally { clearTimeout(timeout) }
}
