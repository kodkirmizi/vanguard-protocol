// ─── EventBus — Async Pub/Sub Core ──────────────────────────────────
//
// Typed event bus with:
//   - Async handler execution with error isolation
//   - Priority ordering (first / normal / last)
//   - Wildcard subscriptions via * suffix (e.g. 'MESSAGE_*')
//   - Once() for single-fire handlers
//   - waitFor() promise-based waiting
//   - Unsubscribe via returned token

import type {
  CouncilEvent,
  EventType,
  EventHandler,
  HandlerPriority,
  UnsubscribeFn,
} from '../types/events'

interface HandlerEntry {
  handler: EventHandler
  priority: HandlerPriority
  once: boolean
}

interface WildcardEntry {
  pattern: string  // e.g. 'MESSAGE_' from 'MESSAGE_*'
  handlers: HandlerEntry[]
}

export class EventBus {
  private handlers = new Map<EventType, HandlerEntry[]>()
  private wildcardHandlers: WildcardEntry[] = []
  private emitCounts = new Map<string, number>()

  // ── Subscribe ─────────────────────────────────────────────────────

  on<E extends CouncilEvent>(
    type: E['type'] | string,
    handler: EventHandler<E>,
    priority: HandlerPriority = 'normal',
  ): UnsubscribeFn {
    if (type.endsWith('*')) {
      return this.subscribeWildcard(type.slice(0, -1), handler as EventHandler, priority)
    }
    return this.subscribeExact(type as EventType, handler as EventHandler, priority, false)
  }

  once<E extends CouncilEvent>(
    type: E['type'] | string,
    handler: EventHandler<E>,
  ): UnsubscribeFn {
    if (type.endsWith('*')) {
      return this.subscribeWildcard(type.slice(0, -1), handler as EventHandler, 'normal', true)
    }
    return this.subscribeExact(type as EventType, handler as EventHandler, 'normal', true)
  }

  // ── Emit ──────────────────────────────────────────────────────────

  async emit<E extends CouncilEvent>(event: E): Promise<void> {
    const type = event.type

    this.emitCounts.set(type, (this.emitCounts.get(type) ?? 0) + 1)

    const matching = this.collectMatchingHandlers(type)

    if (matching.length === 0) return

    const sorted = this.sortByPriority(matching)

    const results = await Promise.allSettled(
      sorted.map((entry) => this.invokeHandler(entry, event)),
    )

    for (const result of results) {
      if (result.status === 'rejected') {
        // Error isolation — log but don't propagate
        console.error(`[EventBus] Handler error for ${type}:`, result.reason)
      }
    }
  }

  // ── Unsubscribe ───────────────────────────────────────────────────

  off(type: EventType, handler: EventHandler): void {
    const entries = this.handlers.get(type)
    if (entries) {
      const idx = entries.findIndex((e) => e.handler === handler)
      if (idx !== -1) entries.splice(idx, 1)
      if (entries.length === 0) this.handlers.delete(type)
    }

    for (const wc of this.wildcardHandlers) {
      const idx = wc.handlers.findIndex((e) => e.handler === handler)
      if (idx !== -1) wc.handlers.splice(idx, 1)
    }
    this.wildcardHandlers = this.wildcardHandlers.filter((w) => w.handlers.length > 0)
  }

  clear(type?: EventType): void {
    if (type) {
      this.handlers.delete(type)
    } else {
      this.handlers.clear()
      this.wildcardHandlers = []
    }
  }

  // ── Utility ───────────────────────────────────────────────────────

  async waitFor<E extends CouncilEvent>(
    type: E['type'],
    timeoutMs?: number,
  ): Promise<E> {
    return new Promise<E>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined

      const unsub = this.once<E>(type, (event) => {
        if (timer) clearTimeout(timer)
        resolve(event)
      })

      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          unsub()
          reject(new Error(`EventBus.waitFor timed out after ${timeoutMs}ms waiting for ${type}`))
        }, timeoutMs)
      }
    })
  }

  getEmitCount(type: EventType): number {
    return this.emitCounts.get(type) ?? 0
  }

  getHandlerCount(type?: EventType): number {
    if (type) {
      const exact = this.handlers.get(type)?.length ?? 0
      const wild = this.wildcardHandlers
        .filter((w) => type.startsWith(w.pattern))
        .reduce((sum, w) => sum + w.handlers.length, 0)
      return exact + wild
    }
    let total = 0
    for (const [, entries] of this.handlers) total += entries.length
    for (const w of this.wildcardHandlers) total += w.handlers.length
    return total
  }

  // ── Private ───────────────────────────────────────────────────────

  private subscribeExact(
    type: EventType,
    handler: EventHandler,
    priority: HandlerPriority,
    once: boolean,
  ): UnsubscribeFn {
    const entry: HandlerEntry = { handler, priority, once }
    const existing = this.handlers.get(type)
    if (existing) {
      existing.push(entry)
    } else {
      this.handlers.set(type, [entry])
    }

    return () => {
      const entries = this.handlers.get(type)
      if (entries) {
        const idx = entries.indexOf(entry)
        if (idx !== -1) entries.splice(idx, 1)
        if (entries.length === 0) this.handlers.delete(type)
      }
    }
  }

  private subscribeWildcard(
    pattern: string,
    handler: EventHandler,
    priority: HandlerPriority,
    once = false,
  ): UnsubscribeFn {
    const entry: HandlerEntry = { handler, priority, once }
    const existing = this.wildcardHandlers.find((w) => w.pattern === pattern)
    if (existing) {
      existing.handlers.push(entry)
    } else {
      this.wildcardHandlers.push({ pattern, handlers: [entry] })
    }

    return () => {
      const wc = this.wildcardHandlers.find((w) => w.pattern === pattern)
      if (wc) {
        const idx = wc.handlers.indexOf(entry)
        if (idx !== -1) wc.handlers.splice(idx, 1)
        if (wc.handlers.length === 0) {
          this.wildcardHandlers = this.wildcardHandlers.filter((w) => w !== wc)
        }
      }
    }
  }

  private collectMatchingHandlers(type: EventType): HandlerEntry[] {
    const result: HandlerEntry[] = []
    const exact = this.handlers.get(type)
    if (exact) result.push(...exact)

    for (const wc of this.wildcardHandlers) {
      if (type.startsWith(wc.pattern)) {
        result.push(...wc.handlers)
      }
    }
    return result
  }

  private sortByPriority(entries: HandlerEntry[]): HandlerEntry[] {
    const order: Record<HandlerPriority, number> = { first: 0, normal: 1, last: 2 }
    return [...entries].sort((a, b) => order[a.priority] - order[b.priority])
  }

  private async invokeHandler(entry: HandlerEntry, event: CouncilEvent): Promise<void> {
    try {
      await entry.handler(event)
    } finally {
      if (entry.once) {
        this.removeHandlerEntry(entry, event.type)
      }
    }
  }

  private removeHandlerEntry(entry: HandlerEntry, type: EventType): void {
    const entries = this.handlers.get(type)
    if (entries) {
      const idx = entries.indexOf(entry)
      if (idx !== -1) entries.splice(idx, 1)
      if (entries.length === 0) this.handlers.delete(type)
    }
    for (const wc of this.wildcardHandlers) {
      const idx = wc.handlers.indexOf(entry)
      if (idx !== -1) wc.handlers.splice(idx, 1)
    }
    this.wildcardHandlers = this.wildcardHandlers.filter((w) => w.handlers.length > 0)
  }
}
