// ─── ContextManager — Selective Attention Memory Module ─────────────
//
// Manages per-persona conversation history with:
//   - Selective attention via relevance scoring
//   - Token budget enforcement
//   - Sliding window with configurable decay
//   - Message categorization and filtering
//   - Session-level record keeping

import type { Message, MessageCategory, PostMessage } from '../types/messages'
import type { ContextOptions, RelevanceResult, TokenBudget, SessionRecord } from '../types/context'
import { DEFAULT_CONTEXT_OPTIONS } from '../types/context'

let messageSeq = 0

export class ContextManager {
  private personaMessages = new Map<string, Message[]>()
  private globalMessages: Message[] = []
  private sessionRecords = new Map<string, SessionRecord>()
  private activeSessionId: string | null = null
  private domainIndex = new Map<string, Set<string>>() // domain → personaIds

  // ── Session ───────────────────────────────────────────────────────

  startSession(sessionId: string, problem: string, mode: string, personaIds: string[]): void {
    this.activeSessionId = sessionId
    this.sessionRecords.set(sessionId, {
      sessionId,
      problem,
      mode,
      startedAt: Date.now(),
      endedAt: null,
      personaCount: personaIds.length,
      totalMessages: 0,
      totalTokens: 0,
      phases: [],
      completedPhases: [],
    })
  }

  endSession(sessionId: string): void {
    const record = this.sessionRecords.get(sessionId)
    if (record) record.endedAt = Date.now()
    this.activeSessionId = null
  }

  getSession(sessionId: string): SessionRecord | undefined {
    return this.sessionRecords.get(sessionId)
  }

  // ── Record ────────────────────────────────────────────────────────

  record(post: PostMessage, tokenCount = 0): Message {
    const sessionId = this.activeSessionId ?? 'default'
    const id = `msg_${sessionId}_${++messageSeq}`

    const message: Message = {
      id,
      sessionId,
      personaId: post.personaId,
      role: post.personaId === 'moderator' ? 'moderator'
        : post.personaId === 'coordinator' ? 'coordinator'
        : post.personaId === 'system' ? 'system'
        : 'persona',
      category: post.category,
      content: post.content,
      round: post.round,
      phase: post.phase,
      timestamp: Date.now(),
      tokenCount,
      metadata: {
        wordCount: post.content.split(/\s+/).filter(Boolean).length,
        ...post.metadata,
      },
      repliesTo: post.repliesTo ?? null,
      mentionedPersonas: this.extractMentions(post.content),
      evidenceLabels: post.evidenceLabels ?? [],
    }

    this.globalMessages.push(message)

    const personaList = this.personaMessages.get(post.personaId)
    if (personaList) {
      personaList.push(message)
    } else {
      this.personaMessages.set(post.personaId, [message])
    }

    const record = this.sessionRecords.get(sessionId)
    if (record) {
      record.totalMessages++
      record.totalTokens += tokenCount
    }

    return message
  }

  // ── Selective Attention ───────────────────────────────────────────

  getContext(personaId: string, options: Partial<ContextOptions> = {}): Message[] {
    const opts = { ...DEFAULT_CONTEXT_OPTIONS, ...options }

    let pool: Message[] = []

    if (opts.includeGlobalContext) {
      pool.push(...this.globalMessages)
    }

    if (opts.includeOwnHistory) {
      const own = this.personaMessages.get(personaId) ?? []
      pool.push(...own)
    }

    // Deduplicate
    const seen = new Set<string>()
    pool = pool.filter((m) => {
      if (seen.has(m.id)) return false
      seen.add(m.id)
      return true
    })

    // Always include mandatory categories
    const mandatory = pool.filter((m) =>
      opts.mandatoryCategories.includes(m.category),
    )

    // Score remaining non-mandatory messages for relevance
    const optional = pool.filter((m) => !opts.mandatoryCategories.includes(m.category))
    const scored: RelevanceResult[] = optional.map((m) => ({
      messageId: m.id,
      score: this.computeRelevance(personaId, m, opts),
      factors: {
        mentionScore: this.scoreMention(personaId, m),
        domainOverlap: 0,
        recencyScore: this.scoreRecency(m, opts.decayFactor),
        replyChainScore: this.scoreReplyChain(personaId, m),
        evidenceAlignmentScore: 0,
      },
    }))

    scored.sort((a, b) => b.score - a.score)
    const scoredMap = new Map(scored.map((s) => [s.messageId, s]))

    // Build final context within token budget
    const result: Message[] = [...mandatory]
    let tokenSum = mandatory.reduce((s, m) => s + m.tokenCount, 0)

    const remaining = optional
      .filter((m) => {
        const s = scoredMap.get(m.id)
        return s && s.score >= opts.minRelevanceScore
      })
      .sort((a, b) => {
        const sa = scoredMap.get(a.id)?.score ?? 0
        const sb = scoredMap.get(b.id)?.score ?? 0
        return sb - sa
      })

    for (const msg of remaining) {
      if (result.length >= opts.maxMessages) break
      if (tokenSum + msg.tokenCount > opts.maxTokens) break
      result.push(msg)
      tokenSum += msg.tokenCount
    }

    // Sort by timestamp so context reads chronologically
    result.sort((a, b) => a.timestamp - b.timestamp)

    return result
  }

  // ── History ───────────────────────────────────────────────────────

  getHistory(personaId: string): Message[] {
    return this.personaMessages.get(personaId) ?? []
  }

  getGlobalHistory(): Message[] {
    return [...this.globalMessages]
  }

  getRoundMessages(round: number): Message[] {
    return this.globalMessages.filter((m) => m.round === round)
  }

  // ── Pruning ───────────────────────────────────────────────────────

  prune(personaId: string, maxTokens: number): number {
    const messages = this.personaMessages.get(personaId)
    if (!messages) return 0

    let tokenSum = 0
    let cutoff = messages.length

    for (let i = messages.length - 1; i >= 0; i--) {
      tokenSum += messages[i]!.tokenCount
      if (tokenSum > maxTokens) {
        cutoff = i + 1
        break
      }
    }

    const removed = messages.splice(0, cutoff)
    return removed.length
  }

  pruneGlobal(maxTokens: number): number {
    let tokenSum = 0
    let cutoff = this.globalMessages.length

    for (let i = this.globalMessages.length - 1; i >= 0; i--) {
      tokenSum += this.globalMessages[i]!.tokenCount
      if (tokenSum > maxTokens) {
        cutoff = i + 1
        break
      }
    }

    const removed = this.globalMessages.splice(0, cutoff)
    return removed.length
  }

  // ── Token Budget ──────────────────────────────────────────────────

  getTokenBudget(personaId: string, maxTokens: number): TokenBudget {
    const messages = this.personaMessages.get(personaId) ?? []
    const used = messages.reduce((s, m) => s + m.tokenCount, 0)
    return {
      personaId,
      maxTokens,
      usedTokens: used,
      remainingTokens: Math.max(0, maxTokens - used),
      messageCount: messages.length,
    }
  }

  estimateTokens(text: string): number {
    // Conservative token estimate: ~4 chars per token
    return Math.ceil(text.length / 4)
  }

  // ── Domain Index ──────────────────────────────────────────────────

  registerPersona(personaId: string, domain: string): void {
    const existing = this.domainIndex.get(domain)
    if (existing) {
      existing.add(personaId)
    } else {
      this.domainIndex.set(domain, new Set([personaId]))
    }
  }

  // ── Relevance Scoring ─────────────────────────────────────────────

  private computeRelevance(personaId: string, msg: Message, opts: ContextOptions): number {
    if (msg.personaId === personaId) return 1.0

    let score = 0

    score += this.scoreMention(personaId, msg) * 0.35
    score += this.scoreRecency(msg, opts.decayFactor) * 0.25
    score += this.scoreReplyChain(personaId, msg) * 0.25
    score += this.scoreCategory(msg.category) * 0.15

    return Math.min(1.0, Math.max(0, score))
  }

  private scoreMention(personaId: string, msg: Message): number {
    if (msg.mentionedPersonas.includes(personaId)) return 1.0
    // Check content for name mentions
    const content = msg.content.toLowerCase()
    if (content.includes(personaId.toLowerCase())) return 0.7
    return 0
  }

  private scoreRecency(msg: Message, decayFactor: number): number {
    const age = Date.now() - msg.timestamp
    const halfLife = 300_000 // 5 minutes
    return Math.pow(decayFactor, age / halfLife)
  }

  private scoreReplyChain(personaId: string, msg: Message): number {
    // Messages that reply to this persona or that this persona replied to
    if (msg.repliesTo) {
      const parent = this.globalMessages.find((m) => m.id === msg.repliesTo)
      if (parent && parent.personaId === personaId) return 1.0
    }
    const ownMessages = this.personaMessages.get(personaId) ?? []
    const repliedToMsg = ownMessages.find((m) => m.repliesTo === msg.id)
    if (repliedToMsg) return 0.8
    return 0
  }

  private scoreCategory(category: MessageCategory): number {
    const weights: Record<MessageCategory, number> = {
      problem_statement: 1.0,
      restatement: 0.9,
      analysis: 0.8,
      cross_exam: 0.7,
      verdict: 0.9,
      interruption: 0.6,
      synthesis: 0.85,
      system: 0.5,
    }
    return weights[category] ?? 0.5
  }

  private extractMentions(content: string): string[] {
    // Extract @name or explicit name references
    const mentions: string[] = []
    const atPattern = /@(\w[\w-]*)/g
    let match: RegExpExecArray | null
    while ((match = atPattern.exec(content)) !== null) {
      if (match[1]) mentions.push(match[1])
    }
    return [...new Set(mentions)]
  }

  // ── Reset ─────────────────────────────────────────────────────────

  reset(): void {
    this.personaMessages.clear()
    this.globalMessages = []
    this.sessionRecords.clear()
    this.activeSessionId = null
    this.domainIndex.clear()
    messageSeq = 0
  }

  dispose(): void {
    this.reset()
  }
}
