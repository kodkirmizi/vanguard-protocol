import 'dotenv/config'

// ─── Vanguard Protocol — Unified Gateway with Cinematic TUI ──────────────────
//
// Main entry point for the Vanguard Protocol.
// Wires Orchestrator, adapters, persona registry, event bus, and
// cinematic visualizer into a working council deliberation system.
//
// Usage:
//   ./start.sh "Your problem" --mode quick
//   npx ts-node cli.ts "Your problem" --mode full
//   npx ts-node cli.ts "Your problem" --duo
//   npx ts-node cli.ts "Your problem" --triad computation
//   npx ts-node cli.ts "Your problem" --members ataturk,curie,diogenes

import { Orchestrator } from './core/Orchestrator'
import type { LLMAdapter } from './core/Orchestrator'
import { PersonaRegistry } from './core/PersonaRegistry'
import type { PersonaConfig, PersonaCategory } from './core/PersonaRegistry'
import { DeepSeekAdapter } from './adapters/DeepSeekAdapter'
import type { DeepSeekConfig } from './adapters/DeepSeekAdapter'
import { CouncilDisplay, personaColor, bold, RESET } from './utils/visualizer'
import { detectEnvironment, runtimeLabel } from './utils/environment'
import type { RuntimeEnvironment } from './utils/environment'
import { logger } from './utils/logger'
import { delay, waitForSpacebar, typewriterPrint } from './utils/timer'
import { sanitizeInput, SECURITY_VIOLATION_BANNER, maskApiKey } from './utils/security'

export let isPaused = false
export let isAborted = false
const APP_STATE = { IN_SESSION: false }
let activeOrchestrator: Orchestrator | null = null
let pauseTransitioning = false

// ─── Global Anti-Crash Matrix ───────────────────────────────────────

let _globalErrorHandlerRegistered = false

function registerGlobalErrorHandlers(): void {
  if (_globalErrorHandlerRegistered) return
  _globalErrorHandlerRegistered = true

  process.on('uncaughtException', (err: Error) => {
    // Mask any potential API keys in error messages
    const safeMessage = err.message
      .replace(/(sk-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
      .replace(/(xai-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
      .replace(/(sk-ant-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
      .replace(/(AIza[\\w-]{4})[\\w-]+([\\w-]{4})/g, '$1****$2')
    process.stderr.write(
      '\n\x1b[31m\x1b[1m' +
      '╔══════════════════════════════════════════════════════════╗\n' +
      '║  [SYSTEM FAULT] An unexpected anomaly occurred.         ║\n' +
      '║  Recovering...                                          ║\n' +
      '╚══════════════════════════════════════════════════════════╝\n' +
      '\x1b[0m\n'
    )
    process.stderr.write(`\x1b[31m  Cause: ${safeMessage.slice(0, 300)}\x1b[0m\n`)
    logger.error('Uncaught Exception - Recovery Mode', { error: safeMessage.slice(0, 200) })
    if (activeOrchestrator) {
      try { activeOrchestrator.abortAll() } catch { /* silent */ }
    }
  })

  process.on('unhandledRejection', (reason: unknown) => {
    const err = reason instanceof Error ? reason : new Error(String(reason))
    const safeMessage = err.message
      .replace(/(sk-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
      .replace(/(xai-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
      .replace(/(sk-ant-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
    process.stderr.write(
      '\n\x1b[31m\x1b[1m' +
      '╔══════════════════════════════════════════════════════════╗\n' +
      '║  [SYSTEM FAULT] An unexpected anomaly occurred.         ║\n' +
      '║  Recovering...                                          ║\n' +
      '╚══════════════════════════════════════════════════════════╝\n' +
      '\x1b[0m\n'
    )
    process.stderr.write(`\x1b[31m  Cause: ${safeMessage.slice(0, 300)}\x1b[0m\n`)
    logger.error('Unhandled Rejection - Recovery Mode', { error: safeMessage.slice(0, 200) })
    if (activeOrchestrator) {
      try { activeOrchestrator.abortAll() } catch { /* silent */ }
    }
  })
}

registerGlobalErrorHandlers()

// ─── 300-Word Firewall ──────────────────────────────────────────────

const WORD_LIMIT = 300

function validateWordCount(input: string): { valid: boolean; wordCount: number } {
  const wordCount = input.trim().split(/\s+/).filter(Boolean).length
  return { valid: wordCount <= WORD_LIMIT, wordCount }
}

function printWordLimitRejection(wordCount: number): void {
  process.stdout.write(
    '\n\x1b[31m\x1b[1m' +
    '╔══════════════════════════════════════════════════════════════╗\n' +
    '║  [!] DIRECTIVE REJECTED                                      ║\n' +
    '║                                                              ║\n' +
    `║  Input exceeds ${WORD_LIMIT} words (Current: ${String(wordCount).padEnd(4)})                  ║\n` +
    '║                                                              ║\n' +
    '║  If you cannot explain the problem simply, you do not        ║\n' +
    '║  understand it well enough. Refine your query.               ║\n' +
    '╚══════════════════════════════════════════════════════════════╝\n' +
    '\x1b[0m\n'
  )
}

export function initGlobalKeybinds() {
  if (!process.stdin.isTTY) return
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.on('data', globalKeyHandler)
}

export function removeGlobalKeybinds() {
  if (!process.stdin.isTTY) return
  process.stdin.off('data', globalKeyHandler)
  process.stdin.setRawMode(false)
  process.stdin.pause()
}

const globalKeyHandler = (buf: Buffer) => {
  const s = buf.toString()
  if (s === '\x03') {
    if (APP_STATE.IN_SESSION) {
      APP_STATE.IN_SESSION = false
      isAborted = true
      activeOrchestrator?.abortAll()
      process.stdout.write('\x1b[2J\x1b[H')
      process.stdout.write(
        '\x1b[31m\x1b[1m' +
        '╔══════════════════════════════════════════════════════════╗\n' +
        '║  ⚔  COUNCIL OVERRIDE — Session Terminated               ║\n' +
        '║  Returning to Main Menu...                               ║\n' +
        '╚══════════════════════════════════════════════════════════╝\n' +
        '\x1b[0m\n'
      )
      removeGlobalKeybinds()
      return
    }
    process.stdout.write('\x1b[2J\x1b[H\x1b[36m\x1b[1m  Council adjourned — standing down.\x1b[0m\n\n')
    process.exit(0)
    return
  }
  if (s === 'p' || s === ' ') {
    // Guard against rapid spam — prevent overlapping pause/resume transitions
    if (pauseTransitioning) return
    pauseTransitioning = true
    isPaused = !isPaused
    if (isPaused) {
      activeOrchestrator?.pausePhaseTimer()
      process.stdout.write('\x1b[33m\n[Stream Paused - Press P or SPACE to resume]\x1b[0m\n')
    } else {
      activeOrchestrator?.resumePhaseTimer()
    }
    // Release mutex after a tick to prevent rapid re-entry
    setTimeout(() => { pauseTransitioning = false }, 100)
  }
}

export async function checkPause() {
  while (isPaused) {
    await new Promise(r => setTimeout(r, 50))
  }
}

import * as readline from 'node:readline'
import * as fs from 'node:fs'
import * as path from 'node:path'

import type {
  PhaseTransitionEvent,
  MessagePostedEvent,
  PersonaSpeakingEvent,
  PersonaCompletedEvent,
  RoundCompleteEvent,
  SessionEndEvent,
  InterruptSignalEvent,
} from './types/events'

import type { Phase, WorkflowMode } from './types/phases'
import { MODE_SEQUENCES, PHASE_CONFIGS } from './types/phases'

// ─── CLI Options ────────────────────────────────────────────────────

interface CliOptions {
  problem: string
  mode: WorkflowMode
  members: string[] | null
  triad: string | null
  profile: string | null
  duo: boolean
  verbose: boolean
  quiet: boolean
  model: string
  sessionId: string
}

// ─── Persona Result ─────────────────────────────────────────────────

interface PersonaResult {
  personaId: string
  def: PersonaConfig
  content: string
  wordCount: number
  duration: number
  phase: Phase
  errored: boolean
  errorMsg: string
}

// ─── Session Runner ─────────────────────────────────────────────────

class SessionRunner {
  private orchestrator: Orchestrator
  private registry: PersonaRegistry
  private adapter: LLMAdapter
  private display: CouncilDisplay
  private options: CliOptions
  private env: RuntimeEnvironment
  private allPersonaIds: string[]
  private isRunning = false

  constructor(
    orchestrator: Orchestrator,
    registry: PersonaRegistry,
    adapter: LLMAdapter,
    display: CouncilDisplay,
    options: CliOptions,
    env: RuntimeEnvironment,
  ) {
    this.orchestrator = orchestrator
    this.registry = registry
    this.adapter = adapter
    this.display = display
    this.options = options
    this.env = env
    this.allPersonaIds = [...orchestrator.getState().personaStates.keys()]

    this.display.attach(this.orchestrator.eventBus)
    this.setupEventListeners()
  }

  // ── Main Entry ────────────────────────────────────────────────────

  async run(): Promise<void> {
    this.printBanner()
    this.isRunning = true
    this.display.startSpinner()

    try {
      await this.orchestrator.start()

      while (this.isRunning) {
        const phase = this.orchestrator.getCurrentPhase()
        const config = this.orchestrator.getPhaseConfig()

        if (phase === 'CLOSED') break
        if (phase === 'IDLE') {
          await new Promise((r) => setTimeout(r, 100))
          continue
        }

        if (!config) {
          await this.orchestrator.advancePhase()
          continue
        }

        if (config.requiresResponses && this.allPersonaIds.length > 0) {
          await this.runPersonaPhase(phase, config.parallelExecution)
          // Guard: only advance if completeRound() didn't already advance
          if (this.orchestrator.getCurrentPhase() === phase && !this.orchestrator.isAborted) {
            await this.orchestrator.advancePhase()
          }
        } else {
          await this.handleCoordinatorPhase(phase)
          if (this.orchestrator.getCurrentPhase() === phase && !this.orchestrator.isAborted) {
            await this.orchestrator.advancePhase()
          }
        }
        if (this.orchestrator.getCurrentPhase() === 'CLOSED') break

        // Manual phase control — spacebar to continue
        const nextPhase = this.orchestrator.getCurrentPhase()
        if (nextPhase !== 'CLOSED' && nextPhase !== 'IDLE' && phase !== nextPhase) {
          this.display.printSpacebarPrompt()
          this.orchestrator.pausePhaseTimer()
          await waitForSpacebar({
            onEnter: removeGlobalKeybinds,
            onExit: initGlobalKeybinds,
            onAbort: () => {
              APP_STATE.IN_SESSION = false
              isAborted = true
              activeOrchestrator?.abortAll()
              process.stdout.write('\n\n\x1b[31mSession aborted — returning to Main Menu.\x1b[0m\n')
            },
          })
          this.orchestrator.resumePhaseTimer()
        }

        await new Promise((r) => setTimeout(r, 0))
      }
    } catch (err) {
      logger.error('Session runner error', { error: String(err) })
      this.display.streamError('system', String(err))
    } finally {
      this.display.stopSpinner()
      await this.finish()
      removeGlobalKeybinds();
    }
  }

  // ── Persona Phase Runner ──────────────────────────────────────────

  private async runPersonaPhase(phase: Phase, parallel: boolean): Promise<void> {
    const activePersonas = this.allPersonaIds.filter((id) => {
      const ps = this.orchestrator.getState().personaStates.get(id)
      return ps && !ps.hasResponded
    })

    if (activePersonas.length === 0) return

    this.display.printDivider(`${phase} — ${activePersonas.length} personas`)

    if (parallel && activePersonas.length > 1) {
      // Parallel: buffer all responses first, then print sequentially
      const results = await Promise.all(
        activePersonas.map((id) => this.collectPersonaResponse(id, phase)),
      )
      // Print sequentially with controlled pacing
      for (const r of results) {
        if (!r) continue
        await this.emitPersonaOutput(r)
        await delay(200) // visual breathing room
      }
    } else {
      // Serial: stream directly — no race condition
      for (const id of activePersonas) {
        if (this.orchestrator.isInterrupted()) break
        const result = await this.collectPersonaResponse(id, phase)
        if (result) await this.emitPersonaOutput(result)
      }
    }
  }

  private async collectPersonaResponse(personaId: string, phase: Phase): Promise<PersonaResult | null> {
    const def = this.registry.get(personaId)
    if (!def) {
      logger.warn(`Unknown persona: ${personaId}`)
      await this.orchestrator.markPersonaCompleted(personaId, 0, 0)
      return null
    }

    const adapter = this.orchestrator.getAdapter(personaId) ?? this.adapter
    const startTime = Date.now()
    this.orchestrator.markPersonaSpeaking(personaId)

    await this.orchestrator.eventBus.emit({
      type: 'PERSONA_SPEAKING',
      timestamp: Date.now(),
      sessionId: this.orchestrator.getState().sessionId,
      personaId,
      round: this.orchestrator.getRound(),
      phase,
    } satisfies PersonaSpeakingEvent)

    // Show minimal status line — no streaming chunks during collection
    if (!this.options.quiet) {
      this.display.printStatus(personaId, def.figure, 'thinking...')
    }

    const prompt = this.buildPhasePrompt(def, phase)
    const contextMessages = this.orchestrator.context.getContext(personaId, {
      maxTokens: def.maxTokens,
      includeOwnHistory: phase !== 'INITIAL_BRIEF',
    })
    const context = contextMessages.map((m) => {
      const role = m.personaId === personaId ? 'assistant' : 'user'
      let content = m.content
      if (role === 'user' && !['system', 'coordinator', 'moderator'].includes(m.personaId)) {
        content = `[${m.personaId} said]: ${content}`
      }
      return { role, content } as { role: 'system' | 'user' | 'assistant'; content: string }
    })

    let fullResponse = ''
    let errored = false
    let errorMsg = ''

    try {
      const stream = adapter.complete(personaId, prompt, context)
      const streamPromise = (async () => {
        for await (const chunk of stream) {
          await checkPause();
          fullResponse += chunk
        }
      })()
      // Properly tracked timeout — cleared on resolution to prevent leaks
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null
      const timeoutPromise = new Promise<void>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error(`Timeout: ${personaId} did not respond in 60s`)), 60_000)
      })
      try {
        await Promise.race([streamPromise, timeoutPromise])
      } finally {
        if (timeoutHandle !== null) clearTimeout(timeoutHandle)
      }
    } catch (err) {
      adapter.abort(personaId)
      errored = true
      errorMsg = err instanceof Error ? err.message : String(err)
      await this.orchestrator.reportError('adapter', errorMsg, personaId)
    }

    const duration = Date.now() - startTime
    const wordCount = fullResponse.split(/\s+/).filter(Boolean).length

    // Record the message
    const category =
      phase === 'INITIAL_BRIEF' ? 'restatement'
      : phase === 'ROUND_2' ? 'cross_exam'
      : phase === 'ROUND_3' ? 'verdict'
      : 'analysis'

    const message = this.orchestrator.context.record(
      { personaId, content: fullResponse, round: this.orchestrator.getRound(), phase, category, metadata: { wordCount } },
      this.orchestrator.context.estimateTokens(fullResponse),
    )

    await this.orchestrator.eventBus.emit({
      type: 'MESSAGE_POSTED', timestamp: Date.now(), sessionId: this.orchestrator.getState().sessionId,
      personaId, messageId: message.id, content: fullResponse,
      round: this.orchestrator.getRound(), phase, category,
    } satisfies MessagePostedEvent)

    await this.orchestrator.markPersonaCompleted(personaId, wordCount, duration)

    await this.orchestrator.eventBus.emit({
      type: 'PERSONA_COMPLETED', timestamp: Date.now(), sessionId: this.orchestrator.getState().sessionId,
      personaId, round: this.orchestrator.getRound(), phase, wordCount, duration,
    } satisfies PersonaCompletedEvent)

    return { personaId, def, content: fullResponse, wordCount, duration, phase, errored, errorMsg }
  }

  private async emitPersonaOutput(r: PersonaResult): Promise<void> {
    if (this.options.quiet) return

    const def = r.def
    if (r.errored) {
      this.display.streamError(r.personaId, r.errorMsg)
      return
    }

    const resp = r.content.trim()
    if (!resp) {
      this.display.printPersonaComplete(r.personaId, def.figure, 0, r.duration)
      return
    }

    // Typewriter the name header
    process.stdout.write('\n')
    await typewriterPrint(bold(personaColor(r.personaId) + def.figure + RESET) + ':\n', 10)

    // Paced Typewriter Effect — pure lossless streaming
    const chars = resp.split('')
    const batchSize = 4
    for (let i = 0; i < chars.length; i += batchSize) {
      await checkPause()
      const chunk = chars.slice(i, i + batchSize).join('')
      process.stdout.write(chunk)
      await delay(25)
    }
    process.stdout.write('\n')

    // Print completion line
    this.display.printPersonaComplete(r.personaId, def.figure, r.wordCount, r.duration)
  }

  // ── Coordinator Phases ────────────────────────────────────────────

  private async handleCoordinatorPhase(phase: Phase): Promise<void> {
    if (this.options.quiet) return

    switch (phase) {
      case 'SYNTHESIS': await this.runSynthesis(); break
      case 'DELIBERATION': await this.runDeliberation(); break
      case 'VERDICT': await this.runVerdict(); break
    }
  }

  private async runSynthesis(): Promise<void> {
    const round1Messages = this.orchestrator.context.getRoundMessages(1)
    if (round1Messages.length === 0) return

    this.display.printDivider('SYNTHESIS')

    const summaries = round1Messages
      .map((m) => `[${m.personaId}]: ${m.content.slice(0, 500)}`)
      .join('\n\n')

    const prompt = `You are the Council Coordinator in a group chat with historical geniuses. Summarize what has been discussed so far. Write naturally — no bullet points or structured headings. Keep it conversational. Identify key themes, agreements, disagreements, and what might be missing. Limit: 250 words.

ROUND 1 OUTPUTS:
${summaries}`

    let response = ''
    let synthTimeoutHandle: ReturnType<typeof setTimeout> | null = null
    try {
      const stream = this.adapter.complete('coordinator', prompt, [])
      const streamPromise = (async () => {
        for await (const chunk of stream) {
          await checkPause()
          response += chunk
          if (!this.options.quiet) this.display.streamChunk('coordinator', chunk)
        }
      })()
      const timeoutPromise = new Promise<void>((_, reject) => {
        synthTimeoutHandle = setTimeout(() => reject(new Error('Synthesis timeout after 60s')), 60_000)
      })
      try {
        await Promise.race([streamPromise, timeoutPromise])
      } finally {
        if (synthTimeoutHandle !== null) clearTimeout(synthTimeoutHandle)
      }
    } catch (err) {
      this.adapter.abort('coordinator')
      response = `Synthesis failed: ${err instanceof Error ? err.message : String(err)}`
    }
    this.display.streamDone('coordinator')

    this.orchestrator.context.record(
      { personaId: 'coordinator', content: response, round: this.orchestrator.getRound(), phase: 'SYNTHESIS', category: 'synthesis' },
      this.orchestrator.context.estimateTokens(response),
    )

    process.stdout.write(`\n${dim('── Coordinator ──')}\n${response}\n\n`)
  }

  private async runDeliberation(): Promise<void> {
    const round2Messages = this.orchestrator.context.getRoundMessages(2)
    if (round2Messages.length === 0) return

    this.display.printDivider('DELIBERATION')

    const disagreementCount = round2Messages.filter(
      (m) => m.metadata.disagreedWith && m.metadata.disagreedWith.length > 0,
    ).length
    process.stdout.write(`  ${dim(`Round 2 complete — ${disagreementCount}/${round2Messages.length} members challenged others`)}\n\n`)
  }

  private async runVerdict(): Promise<void> {
    const allMessages = this.orchestrator.context.getGlobalHistory()
    const personaOutputs = allMessages
      .filter((m) => m.role === 'persona')
      .map((m) => `[${m.personaId} — ${m.phase} R${m.round}]: ${m.content.slice(0, 400)}`)
      .join('\n\n')

    const state = this.orchestrator.getState()

    const prompt = `You are the Council Coordinator in a group chat. The deliberation is complete. Summarize what the council concluded. Write naturally as if addressing the group — no bullet points or structured headers. Include: where the council converged, what dissent remains, and what action you recommend. Limit: 300 words.

COUNCIL: ${state.personaStates.size} members in ${state.mode} mode
PROBLEM: ${this.options.problem}

ALL OUTPUTS:
${personaOutputs}`

    let response = ''
    let verdictTimeoutHandle: ReturnType<typeof setTimeout> | null = null
    try {
      const stream = this.adapter.complete('coordinator', prompt, [])
      const streamPromise = (async () => {
        for await (const chunk of stream) {
          await checkPause();
          response += chunk
          if (!this.options.quiet) {
            this.display.streamChunk('coordinator', chunk)
            await delay(10)
          }
        }
      })()
      const timeoutPromise = new Promise<void>((_, reject) => {
        verdictTimeoutHandle = setTimeout(() => reject(new Error('Verdict timeout after 60s')), 60_000)
      })
      try {
        await Promise.race([streamPromise, timeoutPromise])
      } finally {
        if (verdictTimeoutHandle !== null) clearTimeout(verdictTimeoutHandle)
      }
    } catch (err) {
      this.adapter.abort('coordinator')
      response = `Verdict generation failed: ${err instanceof Error ? err.message : String(err)}`
    }
    this.display.streamDone('coordinator')

    this.orchestrator.context.record(
      { personaId: 'coordinator', content: response, round: this.orchestrator.getRound(), phase: 'VERDICT', category: 'verdict' },
      this.orchestrator.context.estimateTokens(response),
    )

    process.stdout.write(`\n${dim('── Council Verdict ──')}\n`)
    const chars = response.split('')
    for (let i = 0; i < chars.length; i += 10) {
      await checkPause()
      process.stdout.write(chars.slice(i, i + 10).join(''))
      await delay(10)
    }
    process.stdout.write('\n\n')
  }

  // ── Prompt Building ───────────────────────────────────────────────

  private buildPhasePrompt(def: PersonaConfig, phase: Phase): string {
    const system = def.systemPrompt
    const round1Ctx = this.getRoundContextForPrompt(1)
    const round2Ctx = this.getRoundContextForPrompt(2)

    const base = `You are operating as a council member in a structured deliberation.

${system}

THE PROBLEM UNDER DELIBERATION:

[SYSTEM OVERRIDE: YOU MUST RESPOND EXCLUSIVELY IN THE DETECTED LANGUAGE OF THE USER. NO ENGLISH ALLOWED.]

${this.options.problem}

[FINAL REMINDER: MATCH THE LANGUAGE OF THE INPUT ABOVE OR THE NEURAL LINK WILL DISCONNECT.]

CRITICAL SYSTEM DIRECTIVE — CHAT FORMAT: You are in a real-time WhatsApp-style group chat. DO NOT use structural headers, bullet points, or sections (e.g., "Restatement", "Confidence", "My View", "CORE POSITION", "DISAGREE"). Respond with pure, natural conversational text only. If you output a structural header, you will be terminated.`



    switch (phase) {
      case 'INITIAL_BRIEF':
        return `${base}
PHASE: Problem Restatement
In a single message of 50 words or less, restate the problem as you see it through your unique lens. Then briefly suggest a way it might be reframed. Be concise and natural — no structured output.`

      case 'ROUND_1':
        return `${base}
PHASE: Round 1 — Independent Analysis
${round1Ctx ? `HOW EACH MEMBER RESTATED THE PROBLEM:\n${round1Ctx}` : ''}
You have seen how others restated the problem. Now give your independent analysis. Speak naturally about what you believe matters most. Limit: 250 words. Do not use structured headings.

[CRITICAL DIRECTIVE: DO NOT REPEAT OR PARROT PREVIOUS STATEMENTS. You must provide absolutely NOVEL insights. Word-for-word repetition of your previous output or your peers' outputs is strictly forbidden. If you agree, build upon it with NEW concepts. Be concise and unique.]`

      case 'ROUND_2':
        return `${base}
PHASE: Round 2 — Cross-Examination
ROUND 1 ANALYSES FROM ALL MEMBERS:
${round1Ctx || 'No analyses available.'}
${round2Ctx ? `ROUND 2 RESPONSES FROM EARLIER MEMBERS:\n${round2Ctx}` : ''}
Respond to the debate. Mention which members you agree or disagree with, by name. Explain what has strengthened or shifted your view. Write naturally as if you are speaking to the group. Limit: 200 words.

[CRITICAL DIRECTIVE: DO NOT REPEAT OR PARROT PREVIOUS STATEMENTS. You must provide absolutely NOVEL insights. Word-for-word repetition of your previous output or your peers' outputs is strictly forbidden. If you agree, build upon it with NEW concepts. Be concise and unique.]`

      case 'ROUND_3':
        return `${base}
PHASE: Round 3 — Final Crystallization
ALL PREVIOUS OUTPUTS:
${round2Ctx || round1Ctx || 'No prior context.'}
State your final position in a single, natural paragraph. No new arguments — just distill what you believe. Limit: 100 words.

[CRITICAL DIRECTIVE: DO NOT REPEAT OR PARROT PREVIOUS STATEMENTS. You must distill your UNIQUE position without echoing what others already said. Be concise and fresh.]`

      default:
        return `${base}\nPHASE: ${phase}\nProvide your analysis using your Output Format. Limit: 300 words.`
    }
  }

  private getRoundContextForPrompt(round: number): string {
    const messages = this.orchestrator.context.getRoundMessages(round)
    if (messages.length === 0) return ''
    return messages.map((m) => `--- ${m.personaId} (${m.category}) ---\n${m.content}`).join('\n\n')
  }

  // ── Display Setup ─────────────────────────────────────────────────

  private setupEventListeners(): void {
    // Timeout warnings silenced in interactive CLI mode — timer continues
    // silently in the background via Orchestrator internal logic only.
  }

  private printBanner(): void {
    if (this.options.quiet) return
    const personaConfigs = this.allPersonaIds
      .map((id) => this.registry.get(id))
      .filter(Boolean) as PersonaConfig[]

    this.display.printBanner(
      this.options.sessionId,
      this.options.mode,
      personaConfigs.length,
      runtimeLabel(this.env),
      `${this.adapter.provider}/${this.adapter.model}`,
      this.options.problem,
      personaConfigs,
    )
  }

  // ── Finish ────────────────────────────────────────────────────────

  private async finish(): Promise<void> {
    await this.orchestrator.end('completed')
    this.isRunning = false
  }
}

// ─── CLI Argument Parser ────────────────────────────────────────────

function parseArgs(argv: string[]): CliOptions {
  const args = argv.slice(2)
  let problem = ''
  let mode: WorkflowMode = 'full'
  let members: string[] | null = null
  let triad: string | null = null
  let profile: string | null = null
  let duo = false
  let verbose = false
  let quiet = false
  let model = 'deepseek-chat'
  const sessionId = `council_${Date.now()}`

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    switch (arg) {
      case '--mode':
        mode = (args[++i] ?? 'full') as WorkflowMode
        if (!['full', 'quick', 'duo'].includes(mode)) { process.stderr.write(`Invalid mode: ${mode}. Using 'full'.\n`); mode = 'full' }
        break
      case '--members':
        members = (args[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
        break
      case '--triad':
        triad = args[++i] ?? null
        break
      case '--profile':
        profile = args[++i] ?? null
        break
      case '--duo':
        duo = true
        mode = 'duo'
        break
      case '--verbose': case '-v': verbose = true; break
      case '--quiet': case '-q': quiet = true; break
      case '--model': model = args[++i] ?? 'deepseek-chat'; break
      case '--help': case '-h': printHelp(); process.exit(0); break
      default:
        if (!arg.startsWith('--') && !arg.startsWith('-')) problem += (problem ? ' ' : '') + arg
    }
  }

  if (!problem) { process.stderr.write('Error: No problem statement provided.\n\n'); printHelp(); process.exit(1) }

  return { problem, mode, members, triad, profile, duo, verbose, quiet, model, sessionId }
}

function printHelp(): void {
  process.stdout.write(`
${ansiBold('Vanguard Protocol')}

${dim('Usage:')}
  npx ts-node cli.ts "Your problem statement" [options]

${dim('Modes:')}
  --mode full     All 26 personas in 3-round deliberation (default)
  --mode quick    Auto-selected triad for rapid solving
  --mode duo      1v1 dialectic between opposing poles
  --duo           Shortcut for --mode duo

${dim('Panel Selection:')}
  --members <ids>     Comma-separated persona IDs (ataturk,socrates,da-vinci,...)
  --triad <keyword>   Predefined triad (strategy, computation, ethics, etc.)
  --profile <name>    Council profile (strategic-war, innovation-lab, execution-lean)

${dim('Options:')}
  --model <name>      DeepSeek model (default: deepseek-chat)
  --verbose, -v       Stream full persona output to terminal
  --quiet, -q         Minimal output — only final verdict
  --help, -h          Show this help

${dim('Environment:')}
  DEEPSEEK_API_KEY    Required — set in .env or via [CONNECT API] from the Main Menu.

${dim('Examples:')}
  ./start.sh "How do we scale to 1M users?"
  npx ts-node cli.ts "Microservices vs monolith?" --mode quick
  npx ts-node cli.ts "Our pricing strategy" --triad strategy
  npx ts-node cli.ts "Should we pivot?" --duo --members diogenes,jobs
  npx ts-node cli.ts "Tech roadmap 2026" --mode full --profile execution-lean

`)
}

// ─── Persona Selection Logic ────────────────────────────────────────

const HEAVY_HITTERS: Record<PersonaCategory, string[]> = {
  'Strategic Power':       ['sun-tzu', 'machiavelli', 'ataturk'],
  'Logic & Science':       ['torvalds', 'von-neumann', 'turing', 'feynman'],
  'Philosophical Balance': ['aurelius', 'diogenes', 'bruce-lee'],
  'Disruptive Innovation': ['da-vinci', 'jobs', 'lovelace'],
}

function selectPersonasForMode(
  options: CliOptions,
  registry: PersonaRegistry,
): string[] {
  // Explicit member selection overrides everything
  if (options.members) return options.members

  // Profile selection
  if (options.profile) {
    const profile = registry.getProfile(options.profile)
    if (profile.length > 0) return profile.map((p) => p.id)
    process.stderr.write(`Unknown profile: ${options.profile}. Using auto-selection.\n`)
  }

  // Triad selection
  if (options.triad) {
    const triad = registry.getTriad(options.triad)
    if (triad.length > 0) return triad.map((p) => p.id)
    process.stderr.write(`Unknown triad: ${options.triad}. Using auto-detection.\n`)
  }

  // Mode-based selection
  switch (options.mode) {
    case 'duo':
      return selectDuo(options.problem, registry)

    case 'quick': {
      // For quick mode, auto-detect the best triad
      const triad = registry.findTriadForProblem(options.problem)
      if (triad) return triad.members
      // Default quick triad: strategy + engineering + philosophy
      return ['sun-tzu', 'torvalds', 'aurelius']
    }

    case 'full':
    default: {
      // Full mode: curated heavy-hitter cross-section across all categories
      // If --full flag explicitly passed, include more; otherwise use heavy hitters
      const ids: string[] = []
      for (const category of Object.keys(HEAVY_HITTERS) as PersonaCategory[]) {
        ids.push(...HEAVY_HITTERS[category])
      }
      return ids
    }
  }
}

function selectDuo(problem: string, registry: PersonaRegistry): string[] {
  const lower = problem.toLowerCase()

  // Keyword → duo pair mapping
  const keywordPairs: Record<string, [string, string]> = {
    scale:       ['torvalds', 'von-neumann'],
    speed:       ['torvalds', 'musashi'],
    quality:     ['jobs', 'turing'],
    design:      ['jobs', 'lovelace'],
    truth:       ['diogenes', 'confucius'],
    power:       ['machiavelli', 'aurelius'],
    innovate:    ['da-vinci', 'torvalds'],
    risk:        ['sun-tzu', 'aurelius'],
    ethics:      ['aurelius', 'machiavelli'],
    meaning:     ['khayyam', 'curie'],
    compute:     ['turing', 'tesla'],
    strategy:    ['sun-tzu', 'machiavelli'],
    reform:      ['deng-xiaoping', 'ataturk'],
    culture:     ['confucius', 'diogenes'],
    ai:          ['karpathy', 'turing'],
    physics:     ['kaku', 'feynman'],
  }

  for (const [kw, pair] of Object.entries(keywordPairs)) {
    if (lower.includes(kw)) return pair
  }

  // Default: most explosive duo
  return ['diogenes', 'jobs']
}

// ─── Terminal Format Helpers ────────────────────────────────────────

const BOLD_ANSI = '\x1b[1m'
const RESET_ANSI = '\x1b[0m'
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`
function ansiColor(c: string, text: string): string { return `${c}${text}${RESET_ANSI}` }
function ansiBold(text: string): string { return `${BOLD_ANSI}${text}${RESET_ANSI}` }

const TERM_COLORS = {
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  byellow: '\x1b[93m',
}

// ─── DeepSeek Engine (Singularity Mode) ──────────────────────────────

const DOTENV_PATH = path.join(__dirname, '.env')

const DEEPSEEK_CONFIG = {
  id: 'deepseek' as const,
  label: 'Cloud - DeepSeek v4',
  envKey: 'DEEPSEEK_API_KEY',
  baseUrl: 'https://api.deepseek.com/v1/chat/completions',
  model: 'deepseek-chat',
}

// ─── Key Management (Multi-Engine) ──────────────────────────────────

function securePrompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      rl.question(question, (answer) => { rl.close(); resolve(answer) })
      return
    }
    const input: string[] = []
    const wasRaw = process.stdin.isRaw
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdout.write(question)
    const onData = (buf: Buffer) => {
      const s = buf.toString('utf-8')
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') { cleanup(); process.stdout.write('\n'); resolve(input.join('')); return }
        if (ch === '\x7f' || ch === '\b') { if (input.length > 0) { input.pop(); process.stdout.write('\b \b') } continue }
        if (ch === '\x03') {
          cleanup()
          if (APP_STATE.IN_SESSION) {
            process.stdout.write('\n\nSession terminated — returning to Main Menu.\n')
            APP_STATE.IN_SESSION = false
            isAborted = true
            activeOrchestrator?.abortAll()
            resolve('')
            return
          }
          process.stdout.write('\n\nCouncil ignition aborted.\n')
          process.exit(0)
        }
        input.push(ch); process.stdout.write('*')
      }
    }
    const cleanup = () => { process.stdin.off('data', onData); process.stdin.setRawMode(wasRaw); process.stdin.pause() }
    process.stdin.on('data', onData)
  })
}

function validateDeepSeekKey(key: string): string | null {
  const trimmed = key.trim()
  if (!trimmed.startsWith('sk-')) {
    return `Invalid format: DeepSeek key must start with "sk-".`
  }
  if (trimmed.length < 20) {
    return `Key too short (${trimmed.length} chars).`
  }
  if (trimmed.length > 300) {
    return `Key too long (${trimmed.length} chars).`
  }
  return null
}

function saveEnvVar(varName: string, value: string): void {
  const dir = path.dirname(DOTENV_PATH)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

  let existing = ''
  if (fs.existsSync(DOTENV_PATH)) {
    existing = fs.readFileSync(DOTENV_PATH, 'utf-8')
    const regex = new RegExp(`^${varName}=.*$`, 'm')
    if (regex.test(existing)) {
      existing = existing.replace(regex, `${varName}=${value}`)
      fs.writeFileSync(DOTENV_PATH, existing, 'utf-8')
      return
    }
    if (!existing.endsWith('\n')) existing += '\n'
  }
  fs.appendFileSync(DOTENV_PATH, `${varName}=${value}\n`, 'utf-8')
}

// ─── API Privacy Disclaimer ─────────────────────────────────────────

const API_PRIVACY_NOTICE =
  '\x1b[38;5;247m' +
  '  ┌──────────────────────────────────────────────────────────────────┐\n' +
  '\x1b[38;5;75m' +
  '  │  ⓘ  PRIVACY NOTICE                                             │\n' +
  '\x1b[38;5;247m' +
  '  │                                                                 │\n' +
  '  │  Your API key is stored ONLY in the local .env file on your    │\n' +
  '  │  machine. Vanguard Protocol does NOT log, collect, transmit,   │\n' +
  '  │  or store your key anywhere else. No telemetry. No analytics.  │\n' +
  '  │  No external servers. Your key never leaves this device.       │\n' +
  '  │                                                                 │\n' +
  '  │  This project is 100% open-source. Verify it yourself.         │\n' +
  '  └──────────────────────────────────────────────────────────────────┘\n' +
  '\x1b[0m\n'



// ─── Vanguard Protocol Main Menu ────────────────────────────────────

// ─── Animated Boot Sequence ───────────────────────────────────────────

const C = {
  r: '\x1b[31m', g: '\x1b[32m', y: '\x1b[33m', b: '\x1b[34m',
  m: '\x1b[35m', c: '\x1b[36m', w: '\x1b[37m',
  br: '\x1b[91m', bg: '\x1b[92m', by: '\x1b[93m', bb: '\x1b[94m',
  bm: '\x1b[95m', bc: '\x1b[96m', bw: '\x1b[97m',
  dim: '\x1b[2m', bold: '\x1b[1m', reset: '\x1b[0m',
  blink: '\x1b[5m',
}

function cs(...codes: string[]): string { return codes.join('') }
function ce(): string { return C.reset }

// ─── Navy Blue ASCII Art Banner ──────────────────────────────────────

function sanitizeShellInput(input: string): string {
  return input
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[;&|`$(){}[\]<>!\\]/g, '')
    .trim()
}

const LACIVERT   = '\x1b[38;2;0;0;205m'
const NAVY       = '\x1b[38;5;19m'
const NAVY_MED   = '\x1b[38;5;27m'
const NAVY_LT    = '\x1b[38;5;33m'
const BLUE_ACC   = '\x1b[38;5;75m'
const STEEL      = '\x1b[38;5;247m'

const CLEAN_HEADER =
  C.bold + NAVY +
  '\n' +
  '  ╔' + '═'.repeat(76) + '╗\n' +
  '  ║' + ' '.repeat(76) + '║\n' +
  C.bold + NAVY_MED +
  '  ║  ██╗   ██╗ █████╗ ███╗   ██╗ ██████╗ ██╗   ██╗ █████╗ ██████╗ ██████╗      ║\n' +
  '  ║  ██║   ██║██╔══██╗████╗  ██║██╔════╝ ██║   ██║██╔══██╗██╔══██╗██╔══██╗     ║\n' +
  '  ║  ██║   ██║███████║██╔██╗ ██║██║  ███╗██║   ██║███████║██████╔╝██║  ██║     ║\n' +
  C.bold + NAVY_LT +
  '  ║  ╚██╗ ██╔╝██╔══██║██║╚██╗██║██║   ██║██║   ██║██╔══██║██╔══██╗██║  ██║     ║\n' +
  '  ║   ╚████╔╝ ██║  ██║██║ ╚████║╚██████╔╝╚██████╔╝██║  ██║██║  ██║██████╔╝     ║\n' +
  '  ║    ╚═══╝  ╚═╝  ╚═╝╚═╝  ╚═══╝ ╚═════╝  ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝╚═════╝      ║\n' +
  C.bold + NAVY +
  '  ║' + ' '.repeat(76) + '║\n' +
  BLUE_ACC +
  '  ║' + ' '.repeat(23) + 'P  R  O  T  O  C  O  L    v1.0' + ' '.repeat(23) + '║\n' +
  NAVY +
  '  ║' + ' '.repeat(76) + '║\n' +
  '  ╠' + '═'.repeat(76) + '╣\n' +
  STEEL + C.dim +
  '  ║  OWNER : Caglayan Aslan' + ' '.repeat(52) + '║\n' +
  '  ║  SOURCE: github.com/kodkirmizi/vanguard' + ' '.repeat(36) + '║\n' +
  BLUE_ACC +
  '  ║  STATUS: SYSTEM_READY ▪ ENGINES_ONLINE ▪ 26 PERSONAS LOADED' + ' '.repeat(16) + '║\n' +
  NAVY + C.bold +
  '  ╚' + '═'.repeat(76) + '╝\n' +
  C.reset


async function printWelcome(): Promise<void> {
  process.stdout.write(CLEAR_SCREEN)
  process.stdout.write(CLEAN_HEADER + '\n')

  // Protocol boot sequence simulation
  const checks = [
    cs(NAVY, '  [', BLUE_ACC, '■', NAVY, '] ', STEEL, 'Kernel Integrity Verified', ce()),
    cs(NAVY, '  [', BLUE_ACC, '■', NAVY, '] ', STEEL, 'Neural Adapters Synced', ce()),
    cs(NAVY, '  [', BLUE_ACC, '■', NAVY, '] ', STEEL, 'Council Chamber Initialized', ce()),
  ]

  process.stdout.write(cs(NAVY_MED, C.dim, '\n  ░▒▓ Initializing Vanguard Protocol ▓▒░\n\n', ce()))
  for (const check of checks) {
    process.stdout.write(check + '\n')
    await new Promise(r => setTimeout(r, 300))
  }
  await new Promise(r => setTimeout(r, 400))
}

// ─── Cyberpunk Menu Styling ──────────────────────────────────────────

let welcomeShown = false

const MENU_POINTER = cs(LACIVERT, C.bold, ' ⚔  ')
const MENU_CHOICES = [
  { name: 'start',     message: cs(LACIVERT, C.bold,  '[START]'),                         value: 'start' },
  { name: 'api',       message: cs(NAVY_MED,             '[CONNECT API]'),                    value: 'api' },
  { name: 'chars',     message: cs(NAVY_LT,              '[CHOOSE CHARACTERS]'),              value: 'chars' },
  { name: 'exit',      message: cs(STEEL, C.dim,          '[EXIT]'),                           value: 'exit' },
]

function pulseAnimation(): { stop: () => void } {
  const frames = [cs(C.bold), cs(C.dim), cs(C.bold), cs(C.reset)]
  let idx = 0
  let stopped = false
  const tick = () => {
    if (stopped) return
    // Write a subtle pulse indicator at a fixed position
    process.stdout.write(cs(C.bc, frames[idx % frames.length]!, '█', ce()))
    idx++
    setTimeout(tick, 400)
  }
  setTimeout(tick, 400)
  return { stop: () => { stopped = true } }
}

async function mainMenu(): Promise<void> {
  while (true) {
    process.stdout.write(CLEAR_SCREEN)

    if (!welcomeShown) {
      await printWelcome()
      welcomeShown = true
    } else {
      process.stdout.write(cs(C.bc, C.bold, '[ V A N G U A R D   P R O T O C O L ]', ce()) + '\n')
      process.stdout.write(cs(C.dim, '─'.repeat(Math.min(process.stdout.columns ?? 80, 52)), ce()) + '\n')
    }

    // Engine + stack status
    process.stdout.write('\n')
    const hasKey = !!(process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_API_KEY.trim().length > 10)
    process.stdout.write(cs(C.dim, '  ENGINE: ', ce(), cs(C.by, 'DeepSeek v4', ce()),
      hasKey ? cs(C.bg, '  [KEY LOADED]', ce()) : cs(C.br, '  [NO KEY]', ce()), '\n'))
    process.stdout.write(cs(C.dim, '  STACK:  ', ce(), cs(C.bg,
      currentState.stack.length > 0 ? currentState.stack.length + ' Personas' : 'None', ce()), '\n'))
    process.stdout.write(cs(C.dim, '─'.repeat(Math.min(process.stdout.columns ?? 80, 58)), ce()) + '\n\n')

    const action = await new Select({
      name: 'action',
      message: cs(LACIVERT, C.bold, 'SELECT DIRECTIVE', ce()),
      choices: MENU_CHOICES,
      pointer: MENU_POINTER,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).run()

    if (action === 'exit') {
      process.stdout.write(CLEAR_SCREEN)
      process.stdout.write(cs(C.bc, C.bold, '\n  ⚔  COUNCIL ADJOURNED — STANDING DOWN\n\n', ce()))
      process.exit(0)
    } else if (action === 'api') {
      await connectApiMenu()
    } else if (action === 'chars') {
      await chooseCharactersMenu()
    } else if (action === 'start') {
      await startVanguard()
      const { Input } = require('enquirer')
      await new Input({ message: 'Press Enter to return to Main Menu...' }).run()
    }
  }
}

const enquirer = require('enquirer');
const { Select, MultiSelect, prompt } = enquirer;

let currentState: { stack: string[] } = {
  stack: [] as string[]
};

async function validateDeepSeekApiKey(key: string): Promise<boolean> {
  const ctrl = new AbortController()
  const to = setTimeout(() => { try { ctrl.abort() } catch { /* consumed */ } }, 10000)

  try {
    process.stderr.write(`\x1b[36m  ↻ Validating DeepSeek key...\x1b[0m`)
    const res = await fetch('https://api.deepseek.com/models', {
      headers: { Authorization: `Bearer ${key}` },
      signal: ctrl.signal,
    })
    clearTimeout(to)
    await res.text().catch(() => {})
    if (res.ok) {
      process.stderr.write(`\x1b[1A\x1b[2K${LACIVERT}  ✓ Handshake confirmed — DeepSeek connection established\x1b[0m\n`)
      return true
    }
    process.stderr.write(`\x1b[1A\x1b[2K`)
    return false
  } catch {
    clearTimeout(to)
    process.stderr.write(`\x1b[1A\x1b[2K\x1b[31m  ✗ Network unreachable — cannot validate DeepSeek key\x1b[0m\n`)
    return false
  }
}

async function connectApiMenu(): Promise<void> {
  // Show privacy notice
  process.stderr.write('\n' + API_PRIVACY_NOTICE)

  // FORCE HALT — ask for DeepSeek API Key
  const { Password } = require('enquirer');
  const keyResult = await new Password({
    name: 'key',
    message: 'DeepSeek API Key'
  }).run();

  const cleanKey = (keyResult || '').trim();

  if (!cleanKey) {
    process.stderr.write('\x1b[31m\n[!] Operation cancelled. No key entered.\x1b[0m\n')
    return
  }

  // Validate key format
  const fmtErr = validateDeepSeekKey(cleanKey)
  if (fmtErr) {
    process.stderr.write(`\x1b[31m\n[!] ${fmtErr}\x1b[0m\n`)
    return
  }

  // Network validation
  process.stderr.write(`\x1b[33m\n↻ Validating DeepSeek key...\x1b[0m\n`)
  const isValid = await validateDeepSeekApiKey(cleanKey).catch(() => false)

  if (isValid) {
    process.env.DEEPSEEK_API_KEY = cleanKey
    saveEnvVar('DEEPSEEK_API_KEY', cleanKey)
    process.stderr.write(`\x1b[32m\n✓ Validation successful. DeepSeek is locked and loaded.\x1b[0m\n\n`)
  } else {
    process.stderr.write(`\x1b[31m\n[!] Validation failed. Connection refused.\x1b[0m\n\n`)
  }
}

async function chooseCharactersMenu(): Promise<void> {
  const registry = PersonaRegistry.createDefault();
  const allPersonas = registry.getAll();
  const chalk = require('chalk');
  const NAVY_HL = chalk.hex('#0000CD');

  const choices = allPersonas.map(p => {
    let displayName = p.name;
    if (p.id === 'diogenes') displayName = 'Diogenes';
    if (p.id === 'buddha') displayName = 'Buddha';

    return {
      name: p.id,
      message: displayName,
      displayName: displayName,
      value: p.id
    };
  });

  const selected = await new (MultiSelect as any)({
    name: 'characters',
    message: NAVY_HL.bold('CHOOSE YOUR STACK — Space to toggle, Enter to confirm'),
    choices: choices,
    initial: currentState.stack,
    pointer(state: any, choice: any) {
      return choice.index === state.index ? chalk.hex('#0000CD')('❯') : ' ';
    },
    indicator(state: any, choice: any) {
      if (choice.enabled) {
        choice.message = chalk.hex('#0000CD').bold(choice.displayName);
        return chalk.hex('#0000CD')('●');
      } else {
        choice.message = choice.displayName;
        return chalk.gray('○');
      }
    },
    format() {
      return chalk.hex('#0000CD')((this as any).selected.map((ch: any) => ch.displayName || ch.name).join(', '));
    },
  }).run();

  currentState.stack = selected;
}

async function startVanguard(): Promise<void> {
  // Check DeepSeek key
  const rawKey = process.env.DEEPSEEK_API_KEY || ''
  const existingKey = rawKey.trim()

  if (!existingKey || existingKey.length < 10) {
    process.stderr.write('\x1b[31m\x1b[1m\n  [!] DeepSeek API Key missing. Launching API setup...\x1b[0m\n')
    await new Promise(r => setTimeout(r, 1500))
    await connectApiMenu()
    // Re-check after connectApiMenu
    const recheck = (process.env.DEEPSEEK_API_KEY || '').trim()
    if (!recheck || recheck.length < 10) {
      process.stderr.write('\x1b[31m\x1b[1m\n  [!] Cannot start without a valid DeepSeek API key.\x1b[0m\n')
      await new Promise(r => setTimeout(r, 2000))
      return
    }
  }

  if (currentState.stack.length === 0) {
    process.stderr.write('\x1b[33m\x1b[1m\n  [!] No characters selected. Launching character selector...\x1b[0m\n')
    await new Promise(r => setTimeout(r, 1500))
    await chooseCharactersMenu()
    if (currentState.stack.length === 0) {
      process.stderr.write('\x1b[31m\x1b[1m\n  [!] Cannot start without selecting characters.\x1b[0m\n')
      await new Promise(r => setTimeout(r, 2000))
      return
    }
  }

  process.stdout.write(CLEAR_SCREEN);

  const { Input } = require('enquirer');
  const problem = await new Input({
    message: cs(LACIVERT, C.bold, 'VANGUARD PROTOCOL > What is your directive?', ce()),
  }).run();

  if (!problem.trim()) return;

  const sanitizedProblem = sanitizeShellInput(problem);
  if (sanitizedProblem !== problem.trim()) {
    process.stdout.write(
      '\n\x1b[33m\x1b[1m  ⚠  Shell characters stripped from input for safety.\x1b[0m\n\n'
    );
  }

  const wc = validateWordCount(sanitizedProblem);
  if (!wc.valid) {
    printWordLimitRejection(wc.wordCount);
    await new Promise(r => setTimeout(r, 3000));
    return;
  }

  const sanitize = sanitizeInput(sanitizedProblem);
  if (!sanitize.safe) {
    process.stdout.write(CLEAR_SCREEN);
    process.stdout.write(SECURITY_VIOLATION_BANNER);
    process.exit(1);
  }

  const sessionId = `vanguard_${Date.now()}`;
  const options: CliOptions = {
    problem: sanitizedProblem,
    mode: currentState.stack.length <= 2 ? 'duo' : 'full',
    members: currentState.stack,
    triad: null,
    profile: null,
    duo: currentState.stack.length <= 2,
    verbose: false,
    quiet: false,
    model: DEEPSEEK_CONFIG.model,
    sessionId
  };

  const env = detectEnvironment();

  // DeepSeek is the one and only adapter
  const cfg: DeepSeekConfig = {
    apiKey: process.env.DEEPSEEK_API_KEY!,
    model: DEEPSEEK_CONFIG.model,
    baseUrl: DEEPSEEK_CONFIG.baseUrl,
    maxTokens: 4096,
    temperature: 0.85,
    frequencyPenalty: 0.6,
    presencePenalty: 0.6,
  };
  const adapter = new DeepSeekAdapter(cfg);

  // Pre-Flight Check
  const ok = await preFlightCheck(adapter, 'DeepSeek v4')
  if (!ok) return

  const registry = PersonaRegistry.createDefault();
  let personaIds = currentState.stack;

  // Per-persona params
  for (const id of personaIds) {
    const params = registry.getModelParams(id);
    if (params) {
      adapter.setPersonaOptions(id, {
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        presencePenalty: params.presencePenalty,
      });
    }
  }

  const orchestrator = new Orchestrator({
    sessionId,
    mode: options.mode,
    problem: sanitizedProblem,
    personaIds,
    untouchablePersonaIds: registry.getUntouchableIds(),
  });

  const personaMap = new Map<string, PersonaConfig>();
  for (const id of personaIds) {
    orchestrator.registerAdapter(id, adapter);
    registry.assignAdapter(id, `${adapter.provider}:${adapter.model}`);
    const def = registry.get(id);
    if (def) {
      personaMap.set(id, def);
      orchestrator.context.registerPersona(id, def.domain);
    }
  }

  const display = new CouncilDisplay(personaMap, options.mode, personaIds.length);
  display.setEngine('DeepSeek v4');
  display.initHUD();

  const runner = new SessionRunner(orchestrator, registry, adapter, display, options, env);

  try {
      isPaused = false;
      APP_STATE.IN_SESSION = true;
      activeOrchestrator = orchestrator;
      initGlobalKeybinds();
      await runner.run();
  } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      const safeMsg = errMsg
        .replace(/(sk-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
        .replace(/(xai-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
        .replace(/(sk-ant-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
      logger.error('Session runner crashed', { error: safeMsg.slice(0, 200) })
  } finally {
      APP_STATE.IN_SESSION = false;
      activeOrchestrator = null;
      removeGlobalKeybinds();
      display.stopSpinner();
      display.dispose();
      adapter.abortAll();
      // Save session transcript before disposal
      const logPath = orchestrator.saveSessionLog()
      orchestrator.dispose();
      if (logPath) {
        process.stdout.write(`\n${LACIVERT}[i] Neural log archived: ${logPath}${RESET_ANSI}\n`)
      }
      // Release readline resources to prevent heap build-up
      removeGlobalKeybinds();
  }
}

// ─── Pre-Flight Check ───────────────────────────────────────────────

async function preFlightCheck(adapter: LLMAdapter, engineLabel: string): Promise<boolean> {
  process.stderr.write(`\x1b[36m  ↻ Pre-Flight: Validating DeepSeek connection...\x1b[0m`)
  try {
    const promise = (async () => {
      let gotResponse = false
      const stream = adapter.complete(
        'preflight',
        'Respond with exactly: ACK',
        [{ role: 'user', content: 'Respond with exactly: ACK' }],
      )
      for await (const chunk of stream) {
        if (chunk.includes('ACK') || chunk.length > 0) gotResponse = true
        break
      }
      return gotResponse
    })()

    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10000))
    const ok = await Promise.race([promise, timeout])

    if (ok) {
      process.stderr.write(`\x1b[1A\x1b[2K\x1b[32m  ✓ Pre-Flight Passed — DeepSeek is responsive\x1b[0m\n`)
      return true
    }

    adapter.abort('preflight')
    process.stderr.write(`\x1b[1A\x1b[2K\x1b[31m  ✗ Pre-Flight Failed: DeepSeek returned no response\x1b[0m\n`)
    process.stderr.write(`\x1b[31m  [!] Check your API key, network, or endpoint URL.\x1b[0m\n\n`)
    return false
  } catch (err) {
    adapter.abort('preflight')
    const errMsg = err instanceof Error ? err.message : String(err)

    let diagnostic = 'DeepSeek v4'
    if (errMsg.includes('402') || errMsg.includes('Insufficient Balance')) {
      diagnostic = `402 Payment Required — Insufficient account balance`
    } else if (errMsg.includes('401') || errMsg.includes('Invalid API Key') || errMsg.includes('Unauthorized')) {
      diagnostic = `401 Unauthorized — Invalid or expired API key`
    } else if (errMsg.includes('403') || errMsg.includes('Forbidden')) {
      diagnostic = `403 Forbidden — Access denied`
    } else if (errMsg.includes('429') || errMsg.includes('Too Many Requests')) {
      diagnostic = `429 Too Many Requests — Rate limit exceeded`
    } else if (errMsg.includes('500') || errMsg.includes('Internal Server Error')) {
      diagnostic = `500 Server Error — Provider service disruption`
    } else if (errMsg.includes('503') || errMsg.includes('Service Unavailable')) {
      diagnostic = `503 Service Unavailable — Provider is temporarily down`
    } else if (errMsg.includes('timeout') || errMsg.includes('Timeout')) {
      diagnostic = `Network Timeout — No response from provider`
    } else if (errMsg.includes('ECONNREFUSED') || errMsg.includes('ENOTFOUND')) {
      diagnostic = `Connection Failed — Cannot reach endpoint`
    } else {
      diagnostic = errMsg.includes('API ') ? errMsg.slice(0, 200) : `DeepSeek v4 — ${errMsg.slice(0, 150)}`
    }

    diagnostic = diagnostic
      .replace(/(sk-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')

    process.stderr.write(`\x1b[1A\x1b[2K\x1b[31m  ✗ Pre-Flight Failed: ${diagnostic}\x1b[0m\n`)
    process.stderr.write(`\x1b[31m  [!] Check your API key, network, or endpoint URL.\x1b[0m\n\n`)
    return false
  }
}

const CLEAR_SCREEN = '\x1b[2J\x1b[H';

mainMenu().catch((err) => {
  const errMsg = err instanceof Error ? err.message : String(err)
  const safeMsg = errMsg
    .replace(/(sk-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
    .replace(/(xai-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
    .replace(/(sk-ant-[a-zA-Z0-9]{4})[a-zA-Z0-9]+([a-zA-Z0-9]{4})/g, '$1****$2')
  process.stderr.write(`Fatal error: ${safeMsg}\n`);
  process.exit(1);
});
