// ─── Context & Memory Types ─────────────────────────────────────────

import type { Message } from './messages'
import type { Phase } from './phases'

export interface ContextOptions {
  maxTokens: number
  includeGlobalContext: boolean
  includeOwnHistory: boolean
  minRelevanceScore: number
  maxMessages: number
  prioritizeRecent: boolean
  decayFactor: number
  mandatoryCategories: string[]
}

export const DEFAULT_CONTEXT_OPTIONS: ContextOptions = {
  maxTokens: 8192,
  includeGlobalContext: true,
  includeOwnHistory: true,
  minRelevanceScore: 0.1,
  maxMessages: 50,
  prioritizeRecent: true,
  decayFactor: 0.85,
  mandatoryCategories: ['problem_statement', 'system'],
}

export interface RelevanceResult {
  messageId: string
  score: number
  factors: RelevanceFactors
}

export interface RelevanceFactors {
  mentionScore: number
  domainOverlap: number
  recencyScore: number
  replyChainScore: number
  evidenceAlignmentScore: number
}

export interface TokenBudget {
  personaId: string
  maxTokens: number
  usedTokens: number
  remainingTokens: number
  messageCount: number
}

export interface SessionRecord {
  sessionId: string
  problem: string
  mode: string
  startedAt: number
  endedAt: number | null
  personaCount: number
  totalMessages: number
  totalTokens: number
  phases: Phase[]
  completedPhases: Phase[]
}
