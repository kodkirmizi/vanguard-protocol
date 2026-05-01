// ─── Logger — Structured Logging Utility ─────────────────────────────

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_SEVERITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
}

const LEVEL_COLOR: Record<LogLevel, string> = {
  debug: '\x1b[36m', // cyan
  info: '\x1b[32m',  // green
  warn: '\x1b[33m',  // yellow
  error: '\x1b[31m', // red
}

const RESET = '\x1b[0m'

const SENSITIVE_KEYS = [
  'apiKey', 'api_key', 'DEEPSEEK_API_KEY',
  'key', 'token', 'secret',
]

function maskContext(ctx: Record<string, unknown>): Record<string, unknown> {
  const masked: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(ctx)) {
    if (typeof v === 'string' && SENSITIVE_KEYS.some((sk) => k.toLowerCase().includes(sk.toLowerCase()))) {
      masked[k] = v.length > 8 ? v.slice(0, 4) + '***' + v.slice(-4) : '***'
    } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      masked[k] = maskContext(v as Record<string, unknown>)
    } else {
      masked[k] = v
    }
  }
  return masked
}

export interface LogEntry {
  level: LogLevel
  message: string
  timestamp: number
  context?: Record<string, unknown>
}

type LogHandler = (entry: LogEntry) => void

class Logger {
  private minLevel: LogLevel = 'info'
  private handlers: LogHandler[] = []

  setLevel(level: LogLevel): void {
    this.minLevel = level
  }

  onLog(handler: LogHandler): () => void {
    this.handlers.push(handler)
    return () => {
      const idx = this.handlers.indexOf(handler)
      if (idx !== -1) this.handlers.splice(idx, 1)
    }
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.log('debug', message, context)
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.log('info', message, context)
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.log('warn', message, context)
  }

  error(message: string, context?: Record<string, unknown>): void {
    this.log('error', message, context)
  }

  private log(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (LEVEL_SEVERITY[level] < LEVEL_SEVERITY[this.minLevel]) return

    const safeContext = context ? maskContext(context) : undefined

    const entry: LogEntry = {
      level,
      message,
      timestamp: Date.now(),
      context: safeContext,
    }

    // Console output
    const time = new Date(entry.timestamp).toISOString()
    const color = LEVEL_COLOR[level]
    const tag = level.toUpperCase().padEnd(5)
    const ctxStr = safeContext ? ' ' + JSON.stringify(safeContext) : ''
    console.error(`${color}[${time}] ${tag}${RESET} ${message}${ctxStr}`)

    // Forward to registered handlers
    for (const handler of this.handlers) {
      try {
        handler(entry)
      } catch {
        // Handler errors are silent
      }
    }
  }
}

export const logger = new Logger()
