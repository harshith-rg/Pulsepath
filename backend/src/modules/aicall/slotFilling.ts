export const SPECIAL_CONTEXT_OPTIONS = [
  'Road accident',
  'Heart attack / chest pain',
  'Breathing difficulty',
  'Stroke symptoms',
  'Severe bleeding',
  'Burns',
  'Fall / fracture',
  'Seizure',
  'Pregnancy-related emergency',
  'Poisoning',
  'Other',
] as const

export const REQUIRED_SLOT_ORDER = ['type', 'conscious', 'breathing', 'callerPhone', 'callerName', 'specialContext', 'location'] as const

export function missingSlots(slots: {
  type?: unknown
  conscious?: boolean
  breathing?: boolean
  lat?: number
  lng?: number
  callerName?: string
  callerPhone?: string
  specialContext?: string
}): string[] {
  return REQUIRED_SLOT_ORDER.filter((slot) => {
    if (slot === 'type') return !slots.type
    if (slot === 'conscious') return slots.conscious === undefined
    if (slot === 'breathing') return slots.breathing === undefined
    if (slot === 'callerPhone') return !/^\d{10}$/.test(slots.callerPhone ?? '')
    if (slot === 'callerName') return !slots.callerName?.trim()
    if (slot === 'specialContext') return !slots.specialContext
    return !Number.isFinite(slots.lat) || !Number.isFinite(slots.lng)
  })
}

export function nextQuestion(missing: string[]): string {
  if (missing.includes('type')) {
    return 'Please briefly tell me what happened.'
  }

  // Consciousness and breathing are intentionally collected together.
  if (missing.includes('conscious') || missing.includes('breathing')) {
    return 'Is the patient conscious and breathing?'
  }

  if (missing.includes('callerPhone')) {
    return 'What is the best 10-digit phone number to contact you on?'
  }

  if (missing.includes('callerName')) {
    return 'May I have the patient’s full name, please?'
  }

  if (missing.includes('specialContext')) {
    return 'Please select any of the options shown below for special context.'
  }

  if (missing.includes('location')) {
    return 'Detecting your location automatically. Please keep location access allowed on your device.'
  }

  return 'I have collected all the required emergency details.'
}

export type SpecialContext = typeof SPECIAL_CONTEXT_OPTIONS[number] | 'None'

/** Keyword patterns tried (in order) on a lower-cased answer. Covers the button labels in the
 *  call screen ("Burns / fire", "Pregnancy emergency", "Other emergency"), the canonical option
 *  names, and short spoken/typed answers such as "fire" or "heart". */
const CONTEXT_KEYWORDS: ReadonlyArray<readonly [typeof SPECIAL_CONTEXT_OPTIONS[number], RegExp]> = [
  ['Heart attack / chest pain', /\b(heart|chest|cardiac)\b/],
  ['Breathing difficulty', /\b(breath\w*|asthma|choking)\b/],
  ['Stroke symptoms', /\bstroke\b/],
  ['Severe bleeding', /\b(bleed\w*|blood)\b/],
  ['Burns', /\b(burns?|burnt|fire|scald\w*|smoke)\b/],
  ['Fall / fracture', /\b(fall|fell|fracture\w*|broken|bone)\b/],
  ['Seizure', /\b(seizures?|convulsions?|fits?|epilep\w*)\b/],
  ['Pregnancy-related emergency', /\b(pregnan\w*|labou?r|delivery|maternity)\b/],
  ['Poisoning', /\b(poison\w*|overdose|toxic)\b/],
  ['Road accident', /\b(accident|crash|collision|road)\b/],
  ['Other', /\bother\b/],
]

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
}

/**
 * Turns the caller's answer to the "special context" question into one of the canonical options.
 * Accepts a number (1-11 / "one".."eleven"), "0"/"none"/"no", the exact button label, or a
 * keyword such as "fire". Returns undefined when nothing matches so the caller can ask again
 * with a clear message instead of silently repeating the question.
 */
export function resolveSpecialContext(answer: string): SpecialContext | undefined {
  const text = answer.toLowerCase().replace(/[.!?,;:]+$/g, '').replace(/^(?:option|number|press|select|choose)\s+/, '').trim()
  if (!text) return undefined
  if (/^(0|zero|none|no|nope|nothing|skip|no special context|not applicable|n\/a)$/.test(text)) return 'None'
  const numeric = /^\d{1,2}$/.test(text) ? Number(text) : NUMBER_WORDS[text]
  if (numeric !== undefined) return numeric >= 1 && numeric <= SPECIAL_CONTEXT_OPTIONS.length ? SPECIAL_CONTEXT_OPTIONS[numeric - 1] : undefined
  const exact = SPECIAL_CONTEXT_OPTIONS.find((option) => option.toLowerCase() === text)
  if (exact) return exact
  for (const [option, pattern] of CONTEXT_KEYWORDS) if (pattern.test(text)) return option
  return undefined
}
