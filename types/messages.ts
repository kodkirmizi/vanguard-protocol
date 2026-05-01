// ─── Message & Interrupt Types ──────────────────────────────────────

export type MessageCategory =
  | 'problem_statement'
  | 'restatement'
  | 'analysis'
  | 'cross_exam'
  | 'verdict'
  | 'interruption'
  | 'synthesis'
  | 'system'

export type InterruptReason =
  | 'logic_failure'
  | 'goal_reached'
  | 'off_topic'
  | 'quality_issue'
  | 'safety_concern'
  | 'time_limit'
  | 'recursion_detected'
  | 'consensus_risk'
  | 'custom'

export type InterruptPriority = 'critical' | 'high' | 'medium' | 'low'

export type EvidenceLabel = 'empirical' | 'mechanistic' | 'strategic' | 'ethical' | 'heuristic'

export interface Message {
  id: string
  sessionId: string
  personaId: string
  role: 'persona' | 'moderator' | 'coordinator' | 'system'
  category: MessageCategory
  content: string
  round: number
  phase: string
  timestamp: number
  tokenCount: number
  metadata: MessageMetadata
  repliesTo: string | null
  mentionedPersonas: string[]
  evidenceLabels: EvidenceLabel[]
}

export interface MessageMetadata {
  wordCount: number
  restatedProblem?: string
  alternativeFraming?: string
  confidence?: 'high' | 'medium' | 'low'
  disagreedWith?: string[]
  strengthenedBy?: string[]
  positionChange?: string
  keyClaims?: string[]
}

export interface InterruptSignal {
  id: string
  sessionId: string
  sourceId: string
  targetId: string
  reason: InterruptReason
  priority: InterruptPriority
  message: string
  timestamp: number
  acknowledged: boolean
  action: 'stopped' | 'deferred' | 'ignored' | 'pending'
}

export interface PersonaConfig {
  id: string
  name: string
  domain: string
  polarity: string | null
  providerAffinity: string[]
  defaultModel: string
  maxTokens: number
}

export interface PostMessage {
  content: string
  personaId: string
  round: number
  phase: string
  category: MessageCategory
  metadata?: Partial<MessageMetadata>
  repliesTo?: string | null
  evidenceLabels?: EvidenceLabel[]
}
