// ─── DeepSeekAdapter — DeepSeek v4 API Adapter ─────────────────────
//
// Implements LLMAdapter for DeepSeek v4 via the chat completions API.
//   - Full SSE streaming support (AsyncIterable<string>)
//   - AbortController integration for interrupt mechanism
//   - Token-bucket rate limiting
//   - Exponential backoff retries (429, 5xx)
//   - Configurable model, temperature, max tokens

import type { LLMAdapter } from '../core/Orchestrator'
import type { EventBus } from '../core/EventBus'
import { setMaxListeners } from 'node:events'

export interface DeepSeekConfig {
  apiKey: string
  model?: string
  baseUrl?: string
  maxTokens?: number
  temperature?: number
  topP?: number
  frequencyPenalty?: number
  presencePenalty?: number
  requestsPerSecond?: number
  maxRetries?: number
  retryBaseMs?: number
  retryMaxMs?: number
}

export interface DeepSeekCallOptions {
  maxTokens?: number
  temperature?: number
  topP?: number
  frequencyPenalty?: number
  presencePenalty?: number
}

const DEFAULT_CONFIG: Required<DeepSeekConfig> = {
  apiKey: '',
  model: 'deepseek-chat',
  baseUrl: 'https://api.deepseek.com/v1/chat/completions',
  maxTokens: 4096,
  temperature: 0.85,
  topP: 0.9,
  frequencyPenalty: 0.6,
  presencePenalty: 0.6,
  requestsPerSecond: 5,
  maxRetries: 5,
  retryBaseMs: 1000,
  retryMaxMs: 30000,
}

interface RateBucket {
  tokens: number
  lastRefill: number
}

interface ActiveRequest {
  controller: AbortController
  personaId: string
}

interface DeepSeekStreamChunk {
  id: string
  object: string
  created: number
  model: string
  choices: Array<{
    index: number
    delta: {
      content?: string
      role?: string
    }
    finish_reason: string | null
  }>
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}

export class DeepSeekAdapter implements LLMAdapter {
  readonly provider = 'deepseek'
  readonly model: string

  private config: Required<DeepSeekConfig>
  private active = new Map<string, ActiveRequest>()
  private bucket: RateBucket = { tokens: 0, lastRefill: Date.now() }
  private personaOptions = new Map<string, DeepSeekCallOptions>()
  private eventBus?: EventBus

  constructor(config: DeepSeekConfig) {
    this.config = { ...DEFAULT_CONFIG, ...config }
    this.model = this.config.model

    if (!this.config.apiKey) {
      throw new Error('DeepSeekAdapter requires an API key (set DEEPSEEK_API_KEY or pass apiKey)')
    }

    // Initialize bucket at full capacity
    this.bucket.tokens = this.config.requestsPerSecond
  }

    setEventBus(bus: EventBus): void {
    this.eventBus = bus
  }

  // ── Per-Persona Configuration ──────────────────────────────────────

  setPersonaOptions(personaId: string, options: DeepSeekCallOptions): void {
    this.personaOptions.set(personaId, options)
  }

  clearPersonaOptions(personaId: string): void {
    this.personaOptions.delete(personaId)
  }

  // ── Main Interface ─────────────────────────────────────────────────

  async *complete(
    personaId: string,
    prompt: string,
    context: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  ): AsyncIterable<string> {
    const controller = new AbortController()
    setMaxListeners(50, controller.signal)
    this.active.set(personaId, { controller, personaId })

    const systemPrompt = prompt
    const messages = this.buildMessages(systemPrompt, context)

    let attempt = 0
    let lastError: Error | null = null

    while (attempt <= this.config.maxRetries) {
      try {
        await this.waitForRateLimit()

        const options = this.personaOptions.get(personaId)
        const body: Record<string, unknown> = {
          model: this.config.model,
          messages,
          stream: true,
          stream_options: { include_usage: true },
          max_tokens: options?.maxTokens ?? this.config.maxTokens,
          temperature: options?.temperature ?? this.config.temperature,
          top_p: options?.topP ?? this.config.topP,
          frequency_penalty: options?.frequencyPenalty ?? this.config.frequencyPenalty,
          presence_penalty: options?.presencePenalty ?? this.config.presencePenalty,
        }

        const response = await fetch(this.config.baseUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        })

        if (!response.ok) {
          const errorBody = await response.text().catch(() => '')
          throw new Error(`DeepSeek API ${response.status}: ${errorBody.slice(0, 200)}`)
        }

        if (!response.body) {
          throw new Error('DeepSeek API returned empty response body')
        }

        // Read SSE stream
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        try {
          while (true) {
            const { done, value } = await reader.read()

            if (done) break

            buffer += decoder.decode(value, { stream: true })

            // Process complete lines
            const lines = buffer.split('\n')
            buffer = lines.pop() ?? '' // Keep incomplete line in buffer

            for (const line of lines) {
              const trimmed = line.trim()
              if (!trimmed || !trimmed.startsWith('data: ')) continue

              const data = trimmed.slice(6) // Remove "data: " prefix

              if (data === '[DONE]') {
                // Stream complete
                this.active.delete(personaId)
                return
              }

              try {
                const chunk: DeepSeekStreamChunk = JSON.parse(data)
                const content = chunk.choices?.[0]?.delta?.content
                                if (content) {
                  yield content
                }
                if (chunk.usage && this.eventBus) {
                  this.eventBus.emit({
                    type: 'TOKEN_USAGE_UPDATED',
                    timestamp: Date.now(),
                    sessionId: 'default', // Or pass it down
                    personaId: personaId,
                    tokens: chunk.usage.total_tokens
                  })
                }
              } catch {
                // Skip unparseable chunks
              }
            }
          }
        } finally {
          reader.releaseLock()
          this.active.delete(personaId)
        }

        // Success — exit retry loop
        return
      } catch (error) {
        // Check if aborted
        if (error instanceof DOMException && error.name === 'AbortError') {
          this.active.delete(personaId)
          return
        }
        if (error instanceof Error && error.message.includes('aborted')) {
          this.active.delete(personaId)
          return
        }

        lastError = error instanceof Error ? error : new Error(String(error))

        // Fatal 4xx (except 429) — fail immediately, do not retry
        const statusMatch = lastError.message.match(/API (\d{3}):/)
        if (statusMatch) {
          const status = parseInt(statusMatch[1] ?? '', 10)
          if (status >= 400 && status < 500 && status !== 429) {
            this.active.delete(personaId)
            throw lastError
          }
        }

        attempt++

        if (attempt <= this.config.maxRetries) {
          const delay = Math.min(
            this.config.retryBaseMs * Math.pow(2, attempt - 1),
            this.config.retryMaxMs,
          )
          const jitterDelay = delay * (0.5 + Math.random() * 0.5)
          const waitSec = Math.round(jitterDelay / 1000)
          process.stderr.write(`\x1b[33m[Rate Limit Hit for ${personaId} - Retrying in ${waitSec}s...]\x1b[0m\n`)
          await new Promise((resolve) => setTimeout(resolve, jitterDelay))
        }
      }
    }

    // All retries exhausted — circuit breaker engaged
    this.active.delete(personaId)

    // Circuit Breaker: for retryable errors (429, 5xx), return graceful fallback
    const statusMatch = lastError?.message.match(/API (\d{3}):/)
    if (statusMatch) {
      const exhaustedStatus = parseInt(statusMatch[1] ?? '', 10)
      if (exhaustedStatus === 429 || exhaustedStatus >= 500) {
        yield '[System]: Neural link disrupted due to provider limit.'
        return
      }
    }
    // Check for network/timeout errors that are retryable
    if (lastError?.message.includes('fetch') || lastError?.message.includes('timeout') ||
        lastError?.message.includes('ECONNREFUSED') || lastError?.message.includes('ETIMEDOUT') ||
        lastError?.message.includes('ENOTFOUND')) {
      yield '[System]: Neural link disrupted due to network instability.'
      return
    }

    throw lastError ?? new Error('DeepSeekAdapter: all retries exhausted')
  }

  abort(personaId: string): void {
    const request = this.active.get(personaId)
    if (request) {
      request.controller.abort()
      this.active.delete(personaId)
    }
  }

  abortAll(): void {
    for (const [, request] of this.active) {
      request.controller.abort()
    }
    this.active.clear()
  }

  // ── Rate Limiting ──────────────────────────────────────────────────

  private async waitForRateLimit(): Promise<void> {
    const now = Date.now()
    const elapsed = (now - this.bucket.lastRefill) / 1000
    const rps = this.config.requestsPerSecond

    // Refill bucket
    this.bucket.tokens = Math.min(rps, this.bucket.tokens + elapsed * rps)
    this.bucket.lastRefill = now

    if (this.bucket.tokens >= 1) {
      this.bucket.tokens -= 1
      return
    }

    // Need to wait
    const waitMs = Math.ceil(((1 - this.bucket.tokens) / rps) * 1000)
    await new Promise((resolve) => setTimeout(resolve, waitMs))
    this.bucket.tokens = 0
    this.bucket.lastRefill = Date.now()
  }

  // ── Message Building ───────────────────────────────────────────────

  private buildMessages(
    systemPrompt: string,
    context: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  ): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = []
    messages.push({ role: 'system', content: systemPrompt + '\n\n[ABSOLUTE DIRECTIVE: You are strictly forbidden from replying in any language other than the language used in the user\'s prompt below. Detect the user\'s language. Match it exactly. No exceptions, no character-based language quirks.]' })

    for (const msg of context) {
      messages.push({ role: msg.role, content: msg.content })
    }

    return messages
  }

  // ── Status ─────────────────────────────────────────────────────────

  get activeRequests(): number {
    return this.active.size
  }

  get activePersonas(): string[] {
    return [...this.active.keys()]
  }
}
