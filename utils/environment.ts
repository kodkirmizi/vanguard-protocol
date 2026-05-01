// ─── Environment Detection ─────────────────────────────────────────
//
// Detects the current runtime environment (Claude Code, Codex, OpenCode)
// using process environment variables and available CLI tools.
// Falls back to "standalone" for direct execution.

import { execSync } from 'node:child_process'

export type Runtime = 'claude-code' | 'codex' | 'opencode' | 'standalone'

export interface RuntimeEnvironment {
  runtime: Runtime
  runtimeVersion: string | null
  hasDeepSeekKey: boolean
  isInteractive: boolean
  isTTY: boolean
  termWidth: number
  termHeight: number
  host: string
  platform: string
  details: Record<string, string>
}

const ENV_MARKERS: Record<Runtime, string[]> = {
  'claude-code': [
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_PROJECT_DIR',
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_',
  ],
  codex: [
    'CODEX_SESSION_ID',
    'CODEX_CONFIG_DIR',
    'CODEX_API_KEY',
  ],
  opencode: [
    'OPENCODE_SESSION_ID',
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_API_KEY',
  ],
  standalone: [],
}

const BINARY_MARKERS: Record<string, Runtime> = {
  claude: 'claude-code',
  codex: 'codex',
  opencode: 'opencode',
}

export function detectRuntime(): Runtime {
  // 1. Check environment variables (most reliable)
  for (const [runtime, markers] of Object.entries(ENV_MARKERS)) {
    if (runtime === 'standalone') continue
    for (const marker of markers) {
      if (marker.endsWith('_')) {
        // Prefix match — any env var starting with this prefix
        const match = Object.keys(process.env).some((k) => k.startsWith(marker))
        if (match) return runtime as Runtime
      } else {
        // Exact match
        if (process.env[marker] !== undefined) return runtime as Runtime
      }
    }
  }

  // 2. Check for available CLI binaries in PATH
  for (const [binary, runtime] of Object.entries(BINARY_MARKERS)) {
    try {
      execSync(`which ${binary} 2>/dev/null || command -v ${binary} 2>/dev/null || true`, {
        stdio: 'pipe',
        timeout: 2000,
      })
    } catch {
      continue
    }
    // If binary exists, check if we're being called through it
    const parentCmd = process.env._ ?? ''
    if (parentCmd.includes(binary)) return runtime
  }

  // 3. Check common config directories
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '~'
  const { existsSync } = require('node:fs')
  if (existsSync(`${home}/.claude/`)) return 'claude-code'
  if (existsSync(`${home}/.codex/`)) return 'codex'
  if (existsSync(`${home}/.opencode/`)) return 'opencode'

  return 'standalone'
}

export function detectEnvironment(): RuntimeEnvironment {
  const runtime = detectRuntime()
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '~'

  let runtimeVersion: string | null = null
  switch (runtime) {
    case 'claude-code':
      runtimeVersion = process.env.CLAUDE_CODE_VERSION ?? null
      break
    case 'codex':
      runtimeVersion = process.env.CODEX_VERSION ?? null
      break
    case 'opencode':
      runtimeVersion = process.env.OPENCODE_VERSION ?? null
      break
  }

  const details: Record<string, string> = {}
  if (runtime === 'standalone') {
    details.node = process.version
    details.cwd = process.cwd()
    details.home = home
  }

  return {
    runtime,
    runtimeVersion,
    hasDeepSeekKey: !!process.env.DEEPSEEK_API_KEY,
    isInteractive: process.stdin.isTTY && process.stdout.isTTY,
    isTTY: process.stdout.isTTY,
    termWidth: process.stdout.columns ?? 80,
    termHeight: process.stdout.rows ?? 24,
    host: process.env.HOSTNAME ?? process.env.HOST ?? 'unknown',
    platform: `${process.platform}-${process.arch}`,
    details,
  }
}

export function runtimeLabel(env: RuntimeEnvironment): string {
  const labels: Record<Runtime, string> = {
    'claude-code': 'Claude Code',
    codex: 'OpenAI Codex',
    opencode: 'OpenCode',
    standalone: 'Standalone Node.js',
  }
  const version = env.runtimeVersion ? ` v${env.runtimeVersion}` : ''
  return `${labels[env.runtime]}${version}`
}
