// ─── Phase & Workflow State Machine Types ───────────────────────────

export const PHASES = [
  'IDLE',
  'INITIAL_BRIEF',
  'ROUND_1',
  'SYNTHESIS',
  'ROUND_2',
  'DELIBERATION',
  'ROUND_3',
  'VERDICT',
  'CLOSED',
] as const

export type Phase = (typeof PHASES)[number]

export type WorkflowMode = 'full' | 'quick' | 'duo'

export interface PhaseConfig {
  name: Phase
  timeoutMs: number
  minPersonas: number
  maxPersonas: number
  parallelExecution: boolean
  requiresResponses: boolean
  description: string
}

export const PHASE_CONFIGS: Record<WorkflowMode, Partial<Record<Phase, PhaseConfig>>> = {
  full: {
    INITIAL_BRIEF: {
      name: 'INITIAL_BRIEF',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 18,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Each persona restates the problem through their analytical lens',
    },
    ROUND_1: {
      name: 'ROUND_1',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 18,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Independent blind analysis — no peer outputs visible',
    },
    SYNTHESIS: {
      name: 'SYNTHESIS',
      timeoutMs: 60_000,
      minPersonas: 1,
      maxPersonas: 1,
      parallelExecution: false,
      requiresResponses: false,
      description: 'Coordinator synthesizes Round 1 outputs',
    },
    ROUND_2: {
      name: 'ROUND_2',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 18,
      parallelExecution: false,
      requiresResponses: true,
      description: 'Cross-examination — personas engage each other',
    },
    DELIBERATION: {
      name: 'DELIBERATION',
      timeoutMs: 60_000,
      minPersonas: 1,
      maxPersonas: 1,
      parallelExecution: false,
      requiresResponses: false,
      description: 'Enforcement scan — dissent, novelty, agreement checks',
    },
    VERDICT: {
      name: 'VERDICT',
      timeoutMs: 60_000,
      minPersonas: 1,
      maxPersonas: 1,
      parallelExecution: false,
      requiresResponses: true,
      description: 'Synthesize council verdict from all rounds',
    },
  },
  quick: {
    INITIAL_BRIEF: {
      name: 'INITIAL_BRIEF',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 5,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Rapid restatement + analysis in one step',
    },
    ROUND_1: {
      name: 'ROUND_1',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 5,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Rapid analysis — 200 words max',
    },
    ROUND_2: {
      name: 'ROUND_2',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 5,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Final positions — 75 words max',
    },
    VERDICT: {
      name: 'VERDICT',
      timeoutMs: 60_000,
      minPersonas: 1,
      maxPersonas: 1,
      parallelExecution: false,
      requiresResponses: true,
      description: 'Quick verdict synthesis',
    },
  },
  duo: {
    INITIAL_BRIEF: {
      name: 'INITIAL_BRIEF',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 2,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Restatement by both personas',
    },
    ROUND_1: {
      name: 'ROUND_1',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 2,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Opening positions — 300 words max',
    },
    ROUND_2: {
      name: 'ROUND_2',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 2,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Direct response to opponent',
    },
    ROUND_3: {
      name: 'ROUND_3',
      timeoutMs: 60_000,
      minPersonas: 2,
      maxPersonas: 2,
      parallelExecution: true,
      requiresResponses: true,
      description: 'Final statements — 50 words max',
    },
    VERDICT: {
      name: 'VERDICT',
      timeoutMs: 60_000,
      minPersonas: 1,
      maxPersonas: 1,
      parallelExecution: false,
      requiresResponses: true,
      description: 'Duo verdict synthesis',
    },
  },
}

export interface PhaseSequence {
  mode: WorkflowMode
  sequence: Phase[]
}

export const MODE_SEQUENCES: Record<WorkflowMode, PhaseSequence> = {
  full: {
    mode: 'full',
    sequence: ['IDLE', 'INITIAL_BRIEF', 'ROUND_1', 'SYNTHESIS', 'ROUND_2', 'DELIBERATION', 'VERDICT', 'CLOSED'],
  },
  quick: {
    mode: 'quick',
    sequence: ['IDLE', 'INITIAL_BRIEF', 'ROUND_1', 'ROUND_2', 'VERDICT', 'CLOSED'],
  },
  duo: {
    mode: 'duo',
    sequence: ['IDLE', 'INITIAL_BRIEF', 'ROUND_1', 'ROUND_2', 'ROUND_3', 'VERDICT', 'CLOSED'],
  },
}

export interface WorkflowState {
  sessionId: string
  mode: WorkflowMode
  currentPhase: Phase
  phaseIndex: number
  phaseSequence: Phase[]
  round: number
  startedAt: number
  phaseStartedAt: number
  completedRounds: number[]
  interrupted: boolean
  interruptQueue: Array<{
    targetId: string
    reason: string
    priority: string
  }>
  personaStates: Map<string, PersonaPhaseState>
}

export interface PersonaPhaseState {
  personaId: string
  hasResponded: boolean
  responseCount: number
  lastResponseAt: number | null
  isSpeaking: boolean
  wasInterrupted: boolean
  currentWordCount: number
}
