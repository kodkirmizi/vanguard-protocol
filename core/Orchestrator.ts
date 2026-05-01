// ─── Orchestrator — Deterministic Workflow State Machine ────────────
//
// Event-driven orchestrator that manages the Vanguard Protocol deliberation lifecycle.
// Responsibilities:
//   - Phase transitions via a finite state machine (NOT prompt-driven)
//   - Timeout enforcement per phase
//   - Interrupt signal handling (stop/redirect/defer)
//   - LLM adapter registry for multi-provider execution
//   - Persona lifecycle tracking

import type {
  CouncilEvent,
  PhaseTransitionEvent,
  InterruptSignalEvent,
  TimeoutWarningEvent,
  TimeoutTriggeredEvent,
  RoundCompleteEvent,
  ErrorOccurredEvent,
} from '../types/events'

import type {
  Phase,
  WorkflowMode,
  WorkflowState,
  PersonaPhaseState,
  PhaseConfig,
} from '../types/phases'
import { MODE_SEQUENCES, PHASE_CONFIGS, PHASES } from '../types/phases'

import type { InterruptPriority, InterruptReason, PostMessage } from '../types/messages'

import { EventBus } from './EventBus'
import { ContextManager } from './ContextManager'
import { createTimer, type CancellableTimer } from '../utils/timer'
import { logger } from '../utils/logger'
import * as fs from 'node:fs'
import * as path from 'node:path'

// ─── Global Error Boundaries ────────────────────────────────────────

let _orchestratorErrorHandlerRegistered = false

function registerOrchestratorErrorHandlers(): void {
  if (_orchestratorErrorHandlerRegistered) return
  _orchestratorErrorHandlerRegistered = true

  process.on('uncaughtException', (err: Error) => {
    process.stderr.write(
      '\n\x1b[31m\x1b[1m' +
      '╔══════════════════════════════════════════════════════════╗\n' +
      '║  [SYSTEM FAULT] An unexpected anomaly occurred.         ║\n' +
      '║  Recovering...                                          ║\n' +
      '╚══════════════════════════════════════════════════════════╝\n' +
      '\x1b[0m\n'
    )
    process.stderr.write(`\x1b[31m  Cause: ${err.message.slice(0, 200)}\x1b[0m\n`)
    logger.error('Uncaught Exception', { error: err.message.slice(0, 200), stack: err.stack?.slice(0, 500) })
  })

  process.on('unhandledRejection', (reason: unknown) => {
    const msg = reason instanceof Error ? reason.message : String(reason)
    process.stderr.write(
      '\n\x1b[31m\x1b[1m' +
      '╔══════════════════════════════════════════════════════════╗\n' +
      '║  [SYSTEM FAULT] An unexpected anomaly occurred.         ║\n' +
      '║  Recovering...                                          ║\n' +
      '╚══════════════════════════════════════════════════════════╝\n' +
      '\x1b[0m\n'
    )
    process.stderr.write(`\x1b[31m  Cause: ${msg.slice(0, 200)}\x1b[0m\n`)
    logger.error('Unhandled Rejection', { error: msg.slice(0, 200) })
  })
}

registerOrchestratorErrorHandlers()

// ─── LLM Adapter Interface ──────────────────────────────────────────

export interface LLMAdapter {
  readonly provider: string
  readonly model: string
  complete(personaId: string, prompt: string, context: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>): AsyncIterable<string>
  abort(personaId: string): void
  abortAll(): void
  setEventBus?(bus: EventBus): void
}

// ─── Orchestrator Config ────────────────────────────────────────────

export interface OrchestratorConfig {
  sessionId: string
  mode: WorkflowMode
  problem: string
  personaIds: string[]
  untouchablePersonaIds?: string[]
  defaultTimeoutMs?: number
  maxInterruptsPerPhase?: number
}

// ─── Orchestrator ───────────────────────────────────────────────────

export class Orchestrator {
  readonly eventBus = new EventBus()
  readonly context = new ContextManager()

  private state: WorkflowState
  private adapters = new Map<string, LLMAdapter>()
  private personaAdapter = new Map<string, string>()
  private phaseTimer: CancellableTimer | null = null
  #warningTimer: CancellableTimer | null = null
  #remainingMs: number | null = null
  private interruptCount = 0
  private maxInterruptsPerPhase: number
  private abortControllers = new Map<string, AbortController>()
  readonly #untouchable: Set<string>
  private _phaseTransitioning = false
  private _isAborted = false

  constructor(config: OrchestratorConfig) {
    const sequence = MODE_SEQUENCES[config.mode]

    this.#untouchable = new Set(config.untouchablePersonaIds ?? [])

    const personaStates = new Map<string, PersonaPhaseState>()
    for (const id of config.personaIds) {
      personaStates.set(id, {
        personaId: id,
        hasResponded: false,
        responseCount: 0,
        lastResponseAt: null,
        isSpeaking: false,
        wasInterrupted: false,
        currentWordCount: 0,
      })
    }

    this.state = {
      sessionId: config.sessionId,
      mode: config.mode,
      currentPhase: 'IDLE',
      phaseIndex: 0,
      phaseSequence: sequence.sequence,
      round: 0,
      startedAt: Date.now(),
      phaseStartedAt: Date.now(),
      completedRounds: [],
      interrupted: false,
      interruptQueue: [],
      personaStates,
    }

    this.maxInterruptsPerPhase = config.maxInterruptsPerPhase ?? 5

    this.context.startSession(config.sessionId, config.problem, config.mode, config.personaIds)

    this.setupInterruptListener()
  }

  // ── Adapter Registry ──────────────────────────────────────────────

  registerAdapter(personaId: string, adapter: LLMAdapter): void {
    if (adapter.setEventBus) adapter.setEventBus(this.eventBus)
    const key = `${adapter.provider}:${adapter.model}`
    this.adapters.set(key, adapter)
    this.personaAdapter.set(personaId, key)
  }

  getAdapter(personaId: string): LLMAdapter | undefined {
    const key = this.personaAdapter.get(personaId)
    if (!key) return undefined
    return this.adapters.get(key)
  }

  // ── State Machine ─────────────────────────────────────────────────

  getState(): Readonly<WorkflowState> {
    return this.state
  }

  getCurrentPhase(): Phase {
    return this.state.currentPhase
  }

  getPhaseConfig(): PhaseConfig | undefined {
    return PHASE_CONFIGS[this.state.mode]?.[this.state.currentPhase]
  }

  getRound(): number {
    return this.state.round
  }

  isInterrupted(): boolean {
    return this.state.interrupted
  }

  get isAborted(): boolean {
    return this._isAborted
  }

  // ── Phase Transitions ─────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.state.currentPhase !== 'IDLE') {
      throw new Error(`Cannot start — current phase is ${this.state.currentPhase}`)
    }

    logger.info(`Orchestrator starting session ${this.state.sessionId} in ${this.state.mode} mode`)

    // Advance to first real phase (skip IDLE)
    await this.advancePhase()
  }

  async advancePhase(): Promise<void> {
    // Mutex guard — prevent overlapping phase transitions
    if (this._phaseTransitioning) return
    this._phaseTransitioning = true

    try {
      const currentIdx = this.state.phaseIndex
      const nextIdx = currentIdx + 1

      if (nextIdx >= this.state.phaseSequence.length) {
        logger.info('Workflow complete — no more phases')
        return
      }

      const from = this.state.currentPhase
      const to = this.state.phaseSequence[nextIdx]!

      // Guard: halt all phase transitions on abort
      if (this._isAborted) {
        return
      }

      // Guard: can't advance during critical interrupt
      if (this.state.interrupted) {
        logger.warn(`Cannot advance — workflow interrupted (pending: ${this.state.interruptQueue.length})`)
        return
      }

      // Update state
      this.state.currentPhase = to
      this.state.phaseIndex = nextIdx
      this.state.phaseStartedAt = Date.now()
      this.interruptCount = 0

      // Reset persona states for new phase
      for (const [, ps] of this.state.personaStates) {
        ps.hasResponded = false
        ps.isSpeaking = false
        ps.wasInterrupted = false
        ps.currentWordCount = 0
      }

      // Increment round counter for numbered phases
      if (to.startsWith('ROUND_') || to === 'INITIAL_BRIEF') {
        this.state.round++
      }

      // Emit transition event
      const event: PhaseTransitionEvent = {
        type: 'PHASE_TRANSITION',
        timestamp: Date.now(),
        sessionId: this.state.sessionId,
        from,
        to,
        mode: this.state.mode,
        round: this.state.round,
      }
      await this.eventBus.emit(event)

      // Start phase timeout
      this.startPhaseTimer(to)

      logger.info(`Phase: ${from} → ${to} (round ${this.state.round})`)
    } finally {
      this._phaseTransitioning = false
    }
  }

  async forcePhase(phase: Phase): Promise<void> {
    const idx = this.state.phaseSequence.indexOf(phase)
    if (idx === -1) {
      throw new Error(`Phase ${phase} not in sequence for mode ${this.state.mode}`)
    }
    if (idx <= this.state.phaseIndex) {
      throw new Error(`Cannot move backward from ${this.state.currentPhase} to ${phase}`)
    }

    const from = this.state.currentPhase
    this.state.currentPhase = phase
    this.state.phaseIndex = idx
    this.state.phaseStartedAt = Date.now()

    await this.eventBus.emit({
      type: 'PHASE_TRANSITION',
      timestamp: Date.now(),
      sessionId: this.state.sessionId,
      from,
      to: phase,
      mode: this.state.mode,
      round: this.state.round,
    } satisfies PhaseTransitionEvent)

    this.startPhaseTimer(phase)
  }

  // ── Timeout Management ────────────────────────────────────────────

  private startPhaseTimer(phase: Phase, overrideMs?: number): void {
    this.clearPhaseTimer()

    const timeoutMs = overrideMs ?? PHASE_CONFIGS[this.state.mode]?.[phase]?.timeoutMs
    if (!timeoutMs) return

    this.phaseTimer = createTimer(
      () => this.onPhaseTimeout(phase),
      timeoutMs,
    )

    // Warning at 80% of timeout (but not in CLI interactive mode — silenced in visualizer)
    const warningMs = Math.floor(timeoutMs * 0.8)
    this.#warningTimer = createTimer(
      () => {
        this.eventBus.emit({
          type: 'TIMEOUT_WARNING',
          timestamp: Date.now(),
          sessionId: this.state.sessionId,
          personaId: '',
          remainingMs: timeoutMs - warningMs,
          phase,
        } satisfies TimeoutWarningEvent)
      },
      warningMs,
    )
  }

  private clearPhaseTimer(): void {
    if (this.phaseTimer) {
      this.phaseTimer.cancel()
      this.phaseTimer = null
    }
    if (this.#warningTimer) {
      this.#warningTimer.cancel()
      this.#warningTimer = null
    }
    this.#remainingMs = null
  }

  pausePhaseTimer(): void {
    if (!this.phaseTimer || this.phaseTimer.isExpired()) return
    const elapsed = Date.now() - this.state.phaseStartedAt
    const config = this.getPhaseConfig()
    const total = config?.timeoutMs ?? 0
    this.#remainingMs = total > 0 ? Math.max(0, total - elapsed) : null
    this.phaseTimer.cancel()
    this.phaseTimer = null
    if (this.#warningTimer) {
      this.#warningTimer.cancel()
      this.#warningTimer = null
    }
  }

  resumePhaseTimer(): void {
    if (this.#remainingMs === null || this.#remainingMs <= 0) return
    this.startPhaseTimer(this.state.currentPhase, this.#remainingMs)
    this.#remainingMs = null
  }

  private async onPhaseTimeout(phase: Phase): Promise<void> {
    const elapsed = Date.now() - this.state.phaseStartedAt
    const config = PHASE_CONFIGS[this.state.mode]?.[phase]
    const limitMs = config?.timeoutMs ?? 0

    logger.warn(`Phase ${phase} timed out after ${elapsed}ms (limit: ${limitMs}ms)`)

    await this.eventBus.emit({
      type: 'TIMEOUT_TRIGGERED',
      timestamp: Date.now(),
      sessionId: this.state.sessionId,
      personaId: null,
      phase,
      elapsedMs: elapsed,
      limitMs,
    } satisfies TimeoutTriggeredEvent)

    // Auto-advance on timeout
    await this.advancePhase()
  }

  resetPhaseTimer(): void {
    const phase = this.state.currentPhase
    this.startPhaseTimer(phase)
  }

  // ── Interrupt System ──────────────────────────────────────────────

  async interrupt(
    targetId: string,
    reason: InterruptReason,
    priority: InterruptPriority,
    message?: string,
  ): Promise<void> {
    if (this.interruptCount >= this.maxInterruptsPerPhase) {
      logger.warn(`Interrupt limit reached (${this.maxInterruptsPerPhase}) for phase ${this.state.currentPhase}`)
      return
    }

    this.interruptCount++

    const signal: InterruptSignalEvent = {
      type: 'INTERRUPT_SIGNAL',
      timestamp: Date.now(),
      sessionId: this.state.sessionId,
      sourceId: 'moderator',
      targetId,
      reason,
      priority,
      message,
    }

    this.state.interrupted = true
    this.state.interruptQueue.push({ targetId, reason, priority })

    await this.eventBus.emit(signal)

    // Immediate action for critical interrupts
    if (priority === 'critical') {
      this.clearPhaseTimer()
      this.abortPersona(targetId)
    }

    logger.info(`Interrupt: ${targetId} | ${reason} | ${priority}`)
  }

  acknowledgeInterrupt(targetId: string): void {
    this.state.interruptQueue = this.state.interruptQueue.filter((i) => i.targetId !== targetId)
    if (this.state.interruptQueue.length === 0) {
      this.state.interrupted = false
      this.resetPhaseTimer()
    }

    const ps = this.state.personaStates.get(targetId)
    if (ps) ps.wasInterrupted = true
  }

  async emitInterruptAcknowledged(
    interruptId: string,
    targetId: string,
    action: 'stopped' | 'deferred' | 'ignored',
  ): Promise<void> {
    await this.eventBus.emit({
      type: 'INTERRUPT_ACKNOWLEDGED',
      timestamp: Date.now(),
      sessionId: this.state.sessionId,
      interruptId,
      targetId,
      action,
    })
  }

  // ── Persona Lifecycle ─────────────────────────────────────────────

  markPersonaSpeaking(personaId: string): void {
    const ps = this.state.personaStates.get(personaId)
    if (ps) {
      ps.isSpeaking = true
      ps.lastResponseAt = Date.now()
    }
  }

  async markPersonaCompleted(
    personaId: string,
    wordCount: number,
    duration: number,
  ): Promise<void> {
    const ps = this.state.personaStates.get(personaId)
    if (ps) {
      ps.hasResponded = true
      ps.isSpeaking = false
      ps.responseCount++
      ps.currentWordCount = wordCount
    }

    // Check if phase is complete (all personas responded)
    const config = this.getPhaseConfig()
    if (config?.requiresResponses) {
      const allResponded = [...this.state.personaStates.values()].every((p) => p.hasResponded)
      if (allResponded) {
        await this.completeRound()
      }
    }
  }

  async completeRound(): Promise<void> {
    const round = this.state.round
    const responded = [...this.state.personaStates.values()].filter((p) => p.hasResponded).length
    const total = this.state.personaStates.size
    const duration = Date.now() - this.state.phaseStartedAt

    this.state.completedRounds.push(round)

    await this.eventBus.emit({
      type: 'ROUND_COMPLETE',
      timestamp: Date.now(),
      sessionId: this.state.sessionId,
      round,
      personasResponded: responded,
      totalPersonas: total,
      duration,
    } satisfies RoundCompleteEvent)

    this.clearPhaseTimer()
    await this.advancePhase()
  }

  // ── Session Control ───────────────────────────────────────────────

  abortAll(): void {
    if (this._isAborted) return
    this._isAborted = true
    this.clearPhaseTimer()
    for (const [personaId] of this.personaAdapter) {
      this.abortPersona(personaId)
    }
    logger.info('Orchestrator aborted by user — all personas halted')
  }

  async end(reason: 'completed' | 'interrupted' | 'timeout' | 'error' = 'completed'): Promise<void> {
    this.clearPhaseTimer()
    this.context.endSession(this.state.sessionId)

    await this.eventBus.emit({
      type: 'SESSION_END',
      timestamp: Date.now(),
      sessionId: this.state.sessionId,
      reason,
      duration: Date.now() - this.state.startedAt,
    })

    logger.info(`Session ${this.state.sessionId} ended: ${reason}`)
  }

  saveSessionLog(): string | null {
    try {
      const history = this.context.getGlobalHistory()
      if (history.length === 0) return null

      const logsDir = path.join(process.cwd(), 'logs')
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true })
      }

      const filename = `session_${Date.now()}.txt`
      const filepath = path.join(logsDir, filename)

      const lines: string[] = []
      lines.push('═'.repeat(72))
      lines.push('  VANGUARD PROTOCOL — COUNCIL DELIBERATION TRANSCRIPT')
      lines.push('═'.repeat(72))
      lines.push(`  Session ID   : ${this.state.sessionId}`)
      lines.push(`  Mode         : ${this.state.mode.toUpperCase()}`)
      lines.push(`  Personas     : ${[...this.state.personaStates.keys()].join(', ')}`)
      lines.push(`  Started      : ${new Date(this.state.startedAt).toISOString()}`)
      lines.push(`  Ended        : ${new Date().toISOString()}`)
      lines.push(`  Phases       : ${this.state.phaseSequence.join(' → ')}`)
      lines.push(`  Rounds       : ${this.state.round}`)
      lines.push('─'.repeat(72))
      lines.push('')

      for (const m of history) {
        const personaLabel = m.personaId === 'coordinator' ? '[COORDINATOR]' : `[${m.personaId}]`
        const phaseLabel = m.phase ? ` (${m.phase})` : ''
        lines.push(`${personaLabel}${phaseLabel}:`)
        lines.push(m.content)
        lines.push('')
      }

      lines.push('─'.repeat(72))
      lines.push('  END OF TRANSCRIPT')
      lines.push('═'.repeat(72))

      fs.writeFileSync(filepath, lines.join('\n'), 'utf-8')
      return filepath
    } catch (err) {
      logger.error('Failed to write session log', { error: String(err) })
      return null
    }
  }

  async reportError(source: string, error: string, personaId?: string): Promise<void> {
    await this.eventBus.emit({
      type: 'ERROR_OCCURRED',
      timestamp: Date.now(),
      sessionId: this.state.sessionId,
      source,
      error,
      personaId,
      phase: this.state.currentPhase,
    } satisfies ErrorOccurredEvent)
  }

  // ── Private ───────────────────────────────────────────────────────

  private setupInterruptListener(): void {
    this.eventBus.on<InterruptSignalEvent>('INTERRUPT_SIGNAL', (event) => {
      const { priority, targetId } = event

      // VIP gate — Untouchable personas cannot be interrupted
      if (this.#untouchable.has(targetId)) {
        logger.warn(`INTERRUPT BLOCKED: ${targetId} is untouchable — cannot be aborted`)
        return
      }

      if (priority === 'critical' || priority === 'high') {
        const ps = this.state.personaStates.get(targetId)
        if (ps && ps.isSpeaking) {
          this.abortPersona(targetId)
        }
      }
    })
  }

  private abortPersona(personaId: string): void {
    // Double-check: untouchable VIPs cannot be aborted
    if (this.#untouchable.has(personaId)) {
      logger.warn(`Abort blocked: ${personaId} is untouchable`)
      return
    }

    const adapter = this.getAdapter(personaId)
    if (adapter) {
      adapter.abort(personaId)
    }
    const controller = this.abortControllers.get(personaId)
    if (controller) {
      controller.abort()
      this.abortControllers.delete(personaId)
    }
  }

  // ── Disposal ──────────────────────────────────────────────────────

  dispose(): void {
    this.clearPhaseTimer()
    this.eventBus.clear()
    this.adapters.clear()
    this.personaAdapter.clear()
    for (const [, ctrl] of this.abortControllers) {
      ctrl.abort()
    }
    this.abortControllers.clear()
    this.context.dispose()
  }
}
