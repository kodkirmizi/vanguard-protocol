// ─── Vanguard Protocol ──────────────────────────────────────────────────
//
// Event-driven, platform-agnostic council deliberation engine.
// Zero external dependencies — pure TypeScript runtime.

export { EventBus } from './core/EventBus'
export { Orchestrator } from './core/Orchestrator'
export { ContextManager } from './core/ContextManager'

export type { LLMAdapter, OrchestratorConfig } from './core/Orchestrator'

export {
  PHASES,
  PHASE_CONFIGS,
  MODE_SEQUENCES,
  type Phase,
  type WorkflowMode,
  type WorkflowState,
  type PersonaPhaseState,
  type PhaseConfig,
  type PhaseSequence,
} from './types/phases'

export {
  EVENT_TYPES,
  type EventType,
  type CouncilEvent,
  type EventHandler,
  type UnsubscribeFn,
  type HandlerPriority,
} from './types/events'

export type {
  Message,
  MessageCategory,
  PostMessage,
  InterruptSignal as InterruptMessage,
  InterruptReason,
  InterruptPriority,
  EvidenceLabel,
} from './types/messages'

export type {
  ContextOptions,
  RelevanceResult,
  TokenBudget,
  SessionRecord,
} from './types/context'

export { DEFAULT_CONTEXT_OPTIONS } from './types/context'

export { PersonaRegistry } from './core/PersonaRegistry'
export type { PersonaConfig, PersonaCategory, TriadDef, PolarityPair, CouncilProfile } from './core/PersonaRegistry'
export { CATEGORY_WEIGHTS } from './core/PersonaRegistry'

export { DeepSeekAdapter } from './adapters/DeepSeekAdapter'
export type { DeepSeekConfig, DeepSeekCallOptions } from './adapters/DeepSeekAdapter'

export { detectEnvironment, detectRuntime, runtimeLabel } from './utils/environment'
export type { Runtime, RuntimeEnvironment } from './utils/environment'

export { CouncilDisplay } from './utils/visualizer'

export { logger, createTimer, delay, withTimeout, deadline, remaining } from './utils'
