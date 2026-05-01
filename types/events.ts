// ─── Event Type System ───────────────────────────────────────────────

export const EVENT_TYPES = [
  'SESSION_START',
  'SESSION_END',
  'PHASE_TRANSITION',
  'STATE_CHANGE',
  'MESSAGE_POSTED',
  'PERSONA_REGISTERED',
  'PERSONA_SPEAKING',
  'PERSONA_COMPLETED',
  'PERSONA_IDLE',
  'INTERRUPT_SIGNAL',
  'INTERRUPT_ACKNOWLEDGED',
  'ROUND_COMPLETE',
  'CONSENSUS_REACHED',
  'TIMEOUT_WARNING',
  'TIMEOUT_TRIGGERED',
  'ERROR_OCCURRED',
  'ADAPTER_CONNECTED',
  'ADAPTER_FAILED',
  'TOKEN_USAGE_UPDATED',
] as const

export type EventType = (typeof EVENT_TYPES)[number]

export type HandlerPriority = 'first' | 'normal' | 'last'

export interface BaseEvent {
  type: EventType
  timestamp: number
  sessionId: string
}

export interface SessionStartEvent extends BaseEvent {
  type: 'SESSION_START'
  mode: 'full' | 'quick' | 'duo'
  personaIds: string[]
  problem: string
}

export interface SessionEndEvent extends BaseEvent {
  type: 'SESSION_END'
  reason: 'completed' | 'interrupted' | 'timeout' | 'error'
  duration: number
}

import type { Phase, WorkflowMode } from './phases'

export interface PhaseTransitionEvent extends BaseEvent {
  type: 'PHASE_TRANSITION'
  from: Phase
  to: Phase
  mode: WorkflowMode
  round: number
}

export interface StateChangeEvent extends BaseEvent {
  type: 'STATE_CHANGE'
  key: string
  previous: unknown
  current: unknown
}

export interface MessagePostedEvent extends BaseEvent {
  type: 'MESSAGE_POSTED'
  personaId: string
  messageId: string
  content: string
  round: number
  phase: string
  category: 'analysis' | 'cross_exam' | 'restatement' | 'verdict' | 'interruption'
}

export interface PersonaRegisteredEvent extends BaseEvent {
  type: 'PERSONA_REGISTERED'
  personaId: string
  domain: string
  polarity: string | null
}

export interface PersonaSpeakingEvent extends BaseEvent {
  type: 'PERSONA_SPEAKING'
  personaId: string
  round: number
  phase: string
}

export interface PersonaCompletedEvent extends BaseEvent {
  type: 'PERSONA_COMPLETED'
  personaId: string
  round: number
  phase: string
  wordCount: number
  duration: number
}

export interface PersonaIdleEvent extends BaseEvent {
  type: 'PERSONA_IDLE'
  personaId: string
  reason: string
}

export interface InterruptSignalEvent extends BaseEvent {
  type: 'INTERRUPT_SIGNAL'
  sourceId: string
  targetId: string
  reason: InterruptReason
  priority: InterruptPriority
  message?: string
}

export interface InterruptAcknowledgedEvent extends BaseEvent {
  type: 'INTERRUPT_ACKNOWLEDGED'
  interruptId: string
  targetId: string
  action: 'stopped' | 'deferred' | 'ignored'
}

export interface RoundCompleteEvent extends BaseEvent {
  type: 'ROUND_COMPLETE'
  round: number
  personasResponded: number
  totalPersonas: number
  duration: number
}

export interface ConsensusReachedEvent extends BaseEvent {
  type: 'CONSENSUS_REACHED'
  position: string
  agreementRatio: number
  dissenterIds: string[]
}

export interface TimeoutWarningEvent extends BaseEvent {
  type: 'TIMEOUT_WARNING'
  personaId: string
  remainingMs: number
  phase: string
}

export interface TimeoutTriggeredEvent extends BaseEvent {
  type: 'TIMEOUT_TRIGGERED'
  personaId: string | null
  phase: string
  elapsedMs: number
  limitMs: number
}

export interface ErrorOccurredEvent extends BaseEvent {
  type: 'ERROR_OCCURRED'
  source: string
  error: string
  personaId?: string
  phase?: string
}

export interface AdapterConnectedEvent extends BaseEvent {
  type: 'ADAPTER_CONNECTED'
  provider: string
  model: string
  personaId: string
}

export interface AdapterFailedEvent extends BaseEvent {
  type: 'ADAPTER_FAILED'
  provider: string
  model: string
  personaId: string
  error: string
  willFallback: boolean
}


export interface TokenUsageUpdatedEvent extends BaseEvent {
  type: 'TOKEN_USAGE_UPDATED'
  personaId: string
  tokens: number
}

export type CouncilEvent =
  | SessionStartEvent
  | SessionEndEvent
  | PhaseTransitionEvent
  | StateChangeEvent
  | MessagePostedEvent
  | PersonaRegisteredEvent
  | PersonaSpeakingEvent
  | PersonaCompletedEvent
  | PersonaIdleEvent
  | InterruptSignalEvent
  | InterruptAcknowledgedEvent
  | RoundCompleteEvent
  | ConsensusReachedEvent
  | TimeoutWarningEvent
  | TimeoutTriggeredEvent
  | ErrorOccurredEvent
  | AdapterConnectedEvent
  | AdapterFailedEvent
  | TokenUsageUpdatedEvent

export type EventHandler<E extends CouncilEvent = CouncilEvent> = (event: E) => void | Promise<void>

export type UnsubscribeFn = () => void

// Re-export interrupt types used above
import type { InterruptReason, InterruptPriority } from './messages'
export type { InterruptReason, InterruptPriority }
