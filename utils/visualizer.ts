// ─── Cinematic Terminal UI ─────────────────────────────────────────
//
// High-end command-center display for Vanguard Protocol.
//   - Real-time persona output streaming with category-colored prefixes
//   - Live phase progress bar with spinner animations
//   - Interrupt signal flash warnings
//   - Structured status panels
//   - ANSI escape codes only — zero external dependencies

import type { PersonaConfig, PersonaCategory } from '../core/PersonaRegistry'
import type { Phase, WorkflowMode } from '../types/phases'
import type { EventBus } from '../core/EventBus'
import type {
  PhaseTransitionEvent,
  PersonaSpeakingEvent,
  PersonaCompletedEvent,
  RoundCompleteEvent,
  InterruptSignalEvent,
  TimeoutWarningEvent,
  ErrorOccurredEvent,
  SessionEndEvent,
} from '../types/events'
import { PHASE_CONFIGS } from '../types/phases'

// ─── ANSI Codes ─────────────────────────────────────────────────────

const RESET   = '\x1b[0m'
export { RESET }
const BOLD    = '\x1b[1m'
const DIM     = '\x1b[2m'
const HIDDEN  = '\x1b[8m'
const REVERSE = '\x1b[7m'
const CLEAR   = '\x1b[2J\x1b[H'
const LINEUP  = '\x1b[1A'
const LINECLR = '\x1b[2K'
const CURSOR_SAVE    = '\x1b[s'
const CURSOR_RESTORE = '\x1b[u'

const COLORS = {
  red:     '\x1b[31m',  green:  '\x1b[32m', yellow: '\x1b[33m',
  blue:    '\x1b[34m',  magenta:'\x1b[35m', cyan:   '\x1b[36m',
  white:   '\x1b[37m',  gray:   '\x1b[90m',
  bred:    '\x1b[91m',  bgreen: '\x1b[92m', byellow:'\x1b[93m',
  bblue:   '\x1b[94m',  bmagenta:'\x1b[95m', bcyan:  '\x1b[96m',
  bwhite:  '\x1b[97m',
} as const

function color(c: string, text: string): string { return `${c}${text}${RESET}` }
function bold(text: string): string { return `${BOLD}${text}${RESET}` }
export { bold }
function dim(text: string): string { return `${DIM}${text}${RESET}` }

const ANSI_RE = /\x1b\[[0-9;]*m/g
function unstrip(s: string): string { return s.replace(ANSI_RE, '') }

// ─── Category Color Map ─────────────────────────────────────────────

const CATEGORY_COLORS: Record<PersonaCategory, { main: string; accent: string; icon: string }> = {
  'Strategic Power':       { main: COLORS.bred,      accent: COLORS.red,   icon: '◆' },
  'Logic & Science':       { main: COLORS.bcyan,     accent: COLORS.cyan,  icon: '●' },
  'Philosophical Balance': { main: COLORS.bgreen,    accent: COLORS.green, icon: '◇' },
  'Disruptive Innovation': { main: COLORS.byellow,   accent: COLORS.yellow,icon: '▲' },
}

const PERSONA_COLOR_MAP: Record<string, string> = {
  // Strategic Power (red variants)
  ataturk:        COLORS.bred,
  'sun-tzu':      COLORS.red,
  machiavelli:    '\x1b[38;5;167m',
  'deng-xiaoping':'\x1b[38;5;131m',
  musashi:        '\x1b[38;5;124m',
  alexander:      '\x1b[38;5;196m',
  // Logic & Science (cyan/blue variants)
  socrates:       COLORS.bcyan,
  torvalds:       COLORS.bblue,
  karpathy:       COLORS.cyan,
  kaku:           '\x1b[38;5;39m',
  'von-neumann':  '\x1b[38;5;75m',
  curie:          '\x1b[38;5;81m',
  tesla:          '\x1b[38;5;123m',
  turing:         '\x1b[38;5;33m',
  // Philosophical Balance (green/magenta variants)
  aurelius:       COLORS.bgreen,
  diogenes:       COLORS.bmagenta,
  confucius:      COLORS.green,
  'bruce-lee':    '\x1b[38;5;113m',
  khayyam:        '\x1b[38;5;177m',
  buddha:         '\x1b[38;5;108m',
  hypatia:        '\x1b[38;5;140m',
  // Disruptive Innovation (yellow variants)
  'da-vinci':     COLORS.byellow,
  jobs:           COLORS.yellow,
  feynman:        '\x1b[38;5;221m',
  lovelace:       '\x1b[38;5;178m',
  lamarr:         '\x1b[38;5;214m',
}

const FALLBACK_COLOR = COLORS.white

function personaColor(personaId: string): string {
  return PERSONA_COLOR_MAP[personaId] ?? FALLBACK_COLOR
}

export { personaColor }

function categoryIcon(category: PersonaCategory): string {
  return CATEGORY_COLORS[category]?.icon ?? '·'
}

// ─── Display State ──────────────────────────────────────────────────

interface PersonaStreamState {
  personaId: string
  figure: string
  category: PersonaCategory
  phase: string
  startedAt: number
  lastChunk: string
  totalChars: number
  isStreaming: boolean
  completed: boolean
  errored: boolean
}

interface DisplayState {
  width: number
  mode: WorkflowMode
  phase: Phase
  round: number
  phaseDesc: string
  totalPersonas: number
  completedPersonas: number
  personaStreams: Map<string, PersonaStreamState>
  lastInterrupt: { targetId: string; reason: string; priority: string } | null
  sessionDuration: number
  verdictLines: string[]
  engineName: string
  tokensUsed: number
  hudHeight: number
  scrollRegionSet: boolean
}

// ─── CouncilDisplay ─────────────────────────────────────────────────

export class CouncilDisplay {
  private state: DisplayState
  private spinnerIdx = 0
  private spinnerChars = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  private spinnerTimer: ReturnType<typeof setInterval> | null = null
  private personaRegistry: Map<string, PersonaConfig>
  private isActive = false
  private outputBuffer: string[] = []
  private headerLines = 0

  constructor(registry: Map<string, PersonaConfig>, mode: WorkflowMode, totalPersonas: number) {
    this.personaRegistry = registry
    this.state = {
      width: process.stdout.columns ?? 80,
      mode,
      phase: 'IDLE',
      round: 0,
      phaseDesc: '',
      totalPersonas,
      completedPersonas: 0,
      personaStreams: new Map(),
      lastInterrupt: null,
      sessionDuration: 0,
      verdictLines: [],
      engineName: 'DeepSeek',
      tokensUsed: 0,
      hudHeight: 3,
      scrollRegionSet: false,
    }
  }

  // ── Lifecycle ──────────────────────────────────────────────────────

  attach(bus: EventBus): void {
    bus.on<PhaseTransitionEvent>('PHASE_TRANSITION', (e) => {
      if (e.from === 'IDLE') return
      this.state.phase = e.to
      this.state.round = e.round
      const config = PHASE_CONFIGS[e.mode]?.[e.to]
      this.state.phaseDesc = config?.description ?? ''
      this.state.completedPersonas = 0
      this.state.lastInterrupt = null
      if (!this.state.personaStreams.has(e.from)) {
        this.state.personaStreams.clear()
      }
      this.paintPhaseTransition(e.from, e.to)
      this.drawHUD()
    })

    bus.on<PersonaSpeakingEvent>('PERSONA_SPEAKING', (e) => {
      const def = this.personaRegistry.get(e.personaId)
      this.state.personaStreams.set(e.personaId, {
        personaId: e.personaId,
        figure: def?.figure ?? e.personaId,
        category: def?.category ?? 'Logic & Science',
        phase: e.phase,
        startedAt: Date.now(),
        lastChunk: '',
        totalChars: 0,
        isStreaming: true,
        completed: false,
        errored: false,
      })
      this.paintStreamStart(e.personaId)
    })

    bus.on<PersonaCompletedEvent>('PERSONA_COMPLETED', (e) => {
      const stream = this.state.personaStreams.get(e.personaId)
      if (stream) {
        stream.isStreaming = false
        stream.completed = true
      }
      this.state.completedPersonas++
      this.paintCompletion(e.personaId, e.wordCount, e.duration)
      this.drawHUD()
    })

    bus.on<RoundCompleteEvent>('ROUND_COMPLETE', () => {
      this.paintRoundComplete()
    })

    bus.on<InterruptSignalEvent>('INTERRUPT_SIGNAL', (e) => {
      this.state.lastInterrupt = {
        targetId: e.targetId,
        reason: e.reason,
        priority: e.priority,
      }
      this.paintInterrupt(e.targetId, e.reason, e.priority)
    })

    bus.on<TimeoutWarningEvent>('TIMEOUT_WARNING', () => {
      // Timeout warnings silenced in interactive CLI — timers pause on user input
    })

    bus.on<any>('TOKEN_USAGE_UPDATED', (e) => {
      this.addTokens(e.tokens)
      this.drawHUD()
    })

    bus.on<ErrorOccurredEvent>('ERROR_OCCURRED', (e) => {
      const stream = this.state.personaStreams.get(e.personaId ?? '')
      if (stream) {
        stream.errored = true
        stream.isStreaming = false
      }
      this.paintError(e.personaId ?? 'system', e.error)
    })

    bus.on<SessionEndEvent>('SESSION_END', (e) => {
      this.state.sessionDuration = e.duration
      this.paintSessionEnd()
    })
  }

  startSpinner(): void {
    if (this.isActive) return
    this.isActive = true
    this.spinnerTimer = setInterval(() => {
      this.spinnerIdx = (this.spinnerIdx + 1) % this.spinnerChars.length
      this.paintSpinner()
    }, 80)
  }

  stopSpinner(): void {
    this.isActive = false
    if (this.spinnerTimer) {
      clearInterval(this.spinnerTimer)
      this.spinnerTimer = null
    }
  }

  // ── Streaming ──────────────────────────────────────────────────────

  streamChunk(personaId: string, chunk: string): void {
    const stream = this.state.personaStreams.get(personaId)
    if (!stream) return
    stream.lastChunk = chunk
    stream.totalChars += chunk.length
    process.stdout.write(chunk)
  }

  streamDone(personaId: string): void {
    const stream = this.state.personaStreams.get(personaId)
    if (stream) {
      stream.isStreaming = false
    }
    process.stdout.write('\n')
  }

  streamError(personaId: string, err: string): void {
    const stream = this.state.personaStreams.get(personaId)
    if (stream) {
      stream.errored = true
      stream.isStreaming = false
    }
    process.stdout.write(`\n${color(COLORS.red, `  ✗ [${personaId}] ${err}`)}\n`)
  }

  // ── Display Output (non-streaming) ─────────────────────────────────

  printStatic(text: string): void {
    process.stdout.write(text)
  }

  printBoxed(text: string, title?: string): void {
    const width = Math.min(this.state.width - 4, 76)
    const lines = this.wrapText(text, width)

    const topLine = title
      ? `┌─ ${title} ${'─'.repeat(Math.max(0, width - title.length - 2))}┐`
      : `┌${'─'.repeat(width + 2)}┐`

    process.stdout.write(`\n${dim(topLine)}\n`)
    for (const line of lines) {
      process.stdout.write(`${dim('│')} ${line.padEnd(width)} ${dim('│')}\n`)
    }
    process.stdout.write(`${dim(`└${'─'.repeat(width + 2)}┘`)}\n\n`)
  }

  printDivider(label: string): void {
    const width = Math.min(this.state.width, 80)
    const pad = Math.max(0, width - label.length - 4)
    process.stdout.write(`\n${dim(`── ${label} ${'─'.repeat(pad)}`)}\n`)
  }

  // ── Buffered Persona Output (race-condition safe) ──────────────────

  printStatus(personaId: string, figure: string, status: string): void {
    const pc = personaColor(personaId)
    const icon = this.state.personaStreams.get(personaId)?.category
      ? categoryIcon(this.state.personaStreams.get(personaId)!.category)
      : '·'
    process.stdout.write(`${color(pc, `  ${icon} [${figure}]`)} ${dim(status)}\n`)
  }

  printPersonaHeader(personaId: string, figure: string, _category: PersonaCategory, _phase: string): void {
    const pc = personaColor(personaId)
    process.stdout.write(`\n${color(pc, bold(figure))}:\n`)
  }

  printStreamBlock(text: string): void {
    // Print the response with a left margin, auto-wrapping lines
    const margin = '  │ '
    const wrapWidth = Math.min(this.state.width - 6, 74)
    const lines = this.wrapText(text, wrapWidth)
    for (const line of lines) {
      process.stdout.write(`${dim(margin)}${line}\n`)
    }
    process.stdout.write(`${dim('  ─────────────────────────────────────────')}\n`)
  }

  printPersonaComplete(personaId: string, figure: string, wordCount: number, duration: number): void {
    const pc = personaColor(personaId)
    const durationSec = (duration / 1000).toFixed(1)
    process.stdout.write(
      `${color(pc, `  ― ${figure}`)} ${dim(`(${wordCount}w · ${durationSec}s)`)}\n`,
    )
  }

  printSpacebarPrompt(): void {
    const width = Math.min(this.state.width, 80)
    process.stdout.write(
      `\n${color(COLORS.byellow, '▌')} ${bold('[Press SPACE to continue to the next phase...]')} ${color(COLORS.byellow, '▐')}\n`,
    )
  }

  // ── Tactical HUD ───────────────────────────────────────────────────

  setEngine(name: string): void {
    this.state.engineName = name
  }

  addTokens(count: number): void {
    this.state.tokensUsed += count
  }

  initHUD(): void {
    const rows = process.stdout.rows ?? 24
    const scrollRows = rows - this.state.hudHeight
    // Set scroll region to protect HUD area
    if (scrollRows > 0) {
      process.stdout.write(`\x1b[1;${scrollRows}r`)
      this.state.scrollRegionSet = true
      process.stdout.write(`\x1b[${scrollRows};1H`)
    }
    this.drawHUD()
  }

  drawHUD(): void {
    const rows = process.stdout.rows ?? 24
    const cols = this.state.width
    const startRow = rows - this.state.hudHeight + 1

    // Save cursor, move to HUD area, draw, restore
    process.stdout.write('\x1b[s')
    for (let i = 0; i < this.state.hudHeight; i++) {
      const row = startRow + i
      process.stdout.write(`\x1b[${row};1H\x1b[2K`)
      if (i === 0) {
        // Line 1: engine + tokens + phase + controls
        const engineLabel = `ENGINE: ${this.state.engineName}`
        const tokenLabel = `TOKENS: ~${this.state.tokensUsed.toLocaleString()}`
        const phaseLabel = `PHASE: ${this.state.phase}`
        const controlsLabel = `Controls: [P] Pause`
        const left = ` ${color(COLORS.bcyan, engineLabel)}`
        const mid1 = ` ${color(COLORS.byellow, tokenLabel)}`
        const mid2 = ` ${color(COLORS.bmagenta, phaseLabel)}`
        const right = ` ${dim(controlsLabel)}`
        const used = unstrip(left + mid1 + mid2).length
        const available = Math.max(1, cols - used - unstrip(right).length)
        const spacer = available > 2 ? Math.round(available / 3) : 1
        process.stdout.write(`${left}${' '.repeat(spacer)}${mid1}${' '.repeat(spacer)}${mid2}${' '.repeat(spacer)}${right}`)
      } else if (i === 1) {
        // Line 2: progress bar
        const total = this.state.totalPersonas
        const done = this.state.completedPersonas
        const pct = total > 0 ? Math.round((done / total) * 100) : 0
        const bar = this.buildProgressBar(pct, cols - 4)
        process.stdout.write(` ${bar}`)
      } else {
        // Line 3: divider
        process.stdout.write(` ${dim('━'.repeat(cols - 2))}`)
      }
    }
    process.stdout.write('\x1b[u')
  }

  disposeHUD(): void {
    if (this.state.scrollRegionSet) {
      // Reset scroll region to full screen
      process.stdout.write('\x1b[r')
      this.state.scrollRegionSet = false
    }
    // Clear HUD lines
    const rows = process.stdout.rows ?? 24
    const startRow = rows - this.state.hudHeight + 1
    for (let i = 0; i < this.state.hudHeight; i++) {
      process.stdout.write(`\x1b[${startRow + i};1H\x1b[2K`)
    }
    process.stdout.write(`\x1b[${rows};1H`)
  }

  printBanner(sessionId: string, mode: string, personaCount: number, runtime: string, adapter: string, problem: string, personas: PersonaConfig[]): void {
    process.stdout.write(CLEAR)

    const boxWidth = 62
    const padRight = (s: string, w: number) => s.padEnd(w)

    process.stdout.write(`
${color(COLORS.byellow, '╔' + '═'.repeat(boxWidth) + '╗')}
${color(COLORS.byellow, '║')}  ${bold(color(COLORS.byellow, '⚔  VANGUARD PROTOCOL'))} ${dim('— Engine')}${' '.repeat(boxWidth - 36)}${color(COLORS.byellow, '║')}
${color(COLORS.byellow, '╠' + '═'.repeat(boxWidth) + '╣')}
${color(COLORS.byellow, '║')}  ${bold('Mode:')}     ${padRight(mode.toUpperCase(), 50)}${color(COLORS.byellow, '║')}
${color(COLORS.byellow, '║')}  ${bold('Members:')}  ${padRight(String(personaCount), 50)}${color(COLORS.byellow, '║')}
${color(COLORS.byellow, '║')}  ${bold('Runtime:')}  ${padRight(runtime, 50)}${color(COLORS.byellow, '║')}
${color(COLORS.byellow, '║')}  ${bold('Adapter:')}  ${padRight(adapter, 50)}${color(COLORS.byellow, '║')}
${color(COLORS.byellow, '║')}  ${bold('Session:')}  ${padRight(sessionId, 50)}${color(COLORS.byellow, '║')}
${color(COLORS.byellow, '╚' + '═'.repeat(boxWidth) + '╝')}

${dim('Council Members:')}
${personas.map((p) => {
    const pc = personaColor(p.id)
    const icon = categoryIcon(p.category)
    return `  ${color(pc, `${icon} ${p.figure.padEnd(20)}`)} ${dim(p.domain.padEnd(24))} ${dim(`[${p.category}]`)}`
  }).join('\n')}

${dim('─'.repeat(Math.min(this.state.width, 80)))}
${bold('PROBLEM:')} ${problem}
${dim('─'.repeat(Math.min(this.state.width, 80)))}
`)
  }

  // ── Phase Painting ─────────────────────────────────────────────────

  private paintPhaseTransition(from: Phase, to: Phase): void {
    const config = PHASE_CONFIGS[this.state.mode]?.[to]
    const desc = config?.description ?? ''
    const phaseLabel = `${to} (Round ${this.state.round})`

    // Colored phase banner
    const bannerWidth = Math.min(this.state.width, 80)
    const leftPad = Math.floor((bannerWidth - phaseLabel.length - desc.length - 5) / 2)

    process.stdout.write(`\n${color(COLORS.byellow, '▀'.repeat(bannerWidth))}\n`)
    process.stdout.write(
      color(COLORS.bwhite, `${bold(phaseLabel)}`) +
      dim(` ${'·'.repeat(Math.max(1, leftPad - phaseLabel.length))} `) +
      dim(desc) + '\n',
    )
    process.stdout.write(`${color(COLORS.byellow, '▄'.repeat(bannerWidth))}\n\n`)
  }

  private paintStreamStart(personaId: string): void {
    const stream = this.state.personaStreams.get(personaId)
    if (!stream) return
    const pc = personaColor(personaId)
    const icon = categoryIcon(stream.category)
    process.stdout.write(`${color(pc, `  ${icon} [${stream.figure}]`)} `)
  }

  private paintCompletion(personaId: string, wordCount: number, duration: number): void {
    const stream = this.state.personaStreams.get(personaId)
    if (!stream) return
    const pc = personaColor(personaId)
    const durationSec = (duration / 1000).toFixed(1)
    process.stdout.write(
      `${color(pc, `\n  ✓ [${stream.figure}]`)} ${dim(`${wordCount}w · ${durationSec}s`)}\n`,
    )
  }

  private paintRoundComplete(): void {
    const completed = this.state.completedPersonas
    const total = this.state.totalPersonas
    const pct = total > 0 ? Math.round((completed / total) * 100) : 100
    const bar = this.buildProgressBar(pct, 30)

    process.stdout.write(
      `\n${color(COLORS.byellow, bold('  ◆ ROUND COMPLETE'))} ${bar} ${completed}/${total}\n`,
    )
  }

  private paintInterrupt(targetId: string, reason: string, priority: string): void {
    const severityColor = priority === 'critical' ? COLORS.bred : priority === 'high' ? COLORS.byellow : COLORS.yellow
    const def = this.personaRegistry.get(targetId)
    const targetName = def?.figure ?? targetId

    // Flash banner
    const width = Math.min(this.state.width, 80)
    process.stdout.write(`\n${color(severityColor, '█'.repeat(width))}\n`)
    process.stdout.write(
      `${color(COLORS.bwhite, bold(`  ⚡ INTERRUPT [${priority.toUpperCase()}]`))} ` +
      `${color(COLORS.white, `Moderator → ${targetName}: ${reason}`)}\n`,
    )
    process.stdout.write(`${color(severityColor, '█'.repeat(width))}\n\n`)

    // Clear after short delay if critical
    if (priority === 'critical') {
      this.state.lastInterrupt = null
    }
  }

  private paintTimeoutWarning(): void {
    process.stdout.write(
      `\n  ${color(COLORS.byellow, '⏳')} ${color(COLORS.yellow, 'Phase timeout approaching...')}\n`,
    )
  }

  private paintError(personaId: string, error: string): void {
    const def = this.personaRegistry.get(personaId)
    const name = def?.figure ?? personaId
    process.stdout.write(
      `\n  ${color(COLORS.bred, `✗ [${name}]`)} ${color(COLORS.red, error.slice(0, 120))}\n`,
    )
  }

  private paintSessionEnd(): void {
    const durationSec = (this.state.sessionDuration / 1000).toFixed(1)
    const width = Math.min(this.state.width, 80)
    process.stdout.write(`\n${color(COLORS.byellow, '─'.repeat(width))}\n`)
    process.stdout.write(
      `${color(COLORS.byellow, bold('  ⚔  COUNCIL ADJOURNED'))} ${dim(`· Duration: ${durationSec}s`)}\n`,
    )
    process.stdout.write(`${color(COLORS.byellow, '─'.repeat(width))}\n\n`)
  }

  private paintSpinner(): void {
    if (!this.isActive) return
    const streams = [...this.state.personaStreams.values()]
    const active = streams.filter((s) => s.isStreaming)
    if (active.length === 0) return

    const spinner = this.spinnerChars[this.spinnerIdx % this.spinnerChars.length]!
    const names = active.map((s) => {
      const pc = personaColor(s.personaId)
      return color(pc, s.figure)
    }).join(', ')

    // Write spinner overlay at current cursor position
    process.stdout.write(`\r${CURSOR_SAVE}${LINECLR}${dim(spinner)} Processing: ${names}${CURSOR_RESTORE}`)
  }

  // ── Helpers ────────────────────────────────────────────────────────

  buildProgressBar(percent: number, width: number): string {
    const filled = Math.round((percent / 100) * width)
    const empty = width - filled
    const barColor = percent >= 80 ? COLORS.bgreen : percent >= 40 ? COLORS.byellow : COLORS.yellow
    return `${color(barColor, '█'.repeat(filled))}${dim('░'.repeat(empty))} ${percent}%`
  }

  private wrapText(text: string, width: number): string[] {
    const lines: string[] = []
    for (const paragraph of text.split('\n')) {
      if (paragraph.length <= width) {
        lines.push(paragraph)
        continue
      }
      let remaining = paragraph
      while (remaining.length > width) {
        const breakAt = remaining.lastIndexOf(' ', width)
        const cut = breakAt > 0 ? breakAt : width
        lines.push(remaining.slice(0, cut))
        remaining = remaining.slice(cut).trim()
      }
      if (remaining) lines.push(remaining)
    }
    return lines
  }

  dispose(): void {
    this.stopSpinner()
    this.disposeHUD()
  }
}
