// ─── Timer Utilities ─────────────────────────────────────────────────
//
// Native timeout utilities — no external dependencies.

export interface CancellableTimer {
  cancel: () => void
  isExpired: () => boolean
}

export function createTimer(
  callback: () => void,
  delayMs: number,
): CancellableTimer {
  let expired = false
  let invoked = false

  const timeout = setTimeout(() => {
    expired = true
    invoked = true
    callback()
  }, delayMs)

  return {
    cancel: () => {
      clearTimeout(timeout)
      expired = true
    },
    isExpired: () => expired,
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label?: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout of ${timeoutMs}ms exceeded${label ? ` (${label})` : ''}`))
    }, timeoutMs)

    promise
      .then((value) => {
        clearTimeout(timer)
        resolve(value)
      })
      .catch((err) => {
        clearTimeout(timer)
        reject(err)
      })
  })
}

export function deadline(ms: number): number {
  return Date.now() + ms
}

export function remaining(deadlineMs: number): number {
  return Math.max(0, deadlineMs - Date.now())
}

// ─── Typewriter Effect ──────────────────────────────────────────────

export async function typewriterPrint(
  text: string,
  delayMs: number = 15,
  abortSignal?: { aborted: boolean },
): Promise<void> {
  for (let i = 0; i < text.length; i++) {
    if (abortSignal?.aborted) return
    const char = text[i]!
    if (char === '\n') {
      process.stdout.write('\n')
    } else {
      process.stdout.write(char)
    }
    await new Promise<void>(r => setTimeout(r, delayMs))
  }
}

export function waitForSpacebar(opts?: { onEnter?: () => void; onExit?: () => void; onAbort?: () => void }): Promise<void> {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      console.log('\n[Non-interactive mode — continuing automatically after 2s]')
      setTimeout(resolve, 2000)
      return
    }

    // Temporarily suspend global keybinds to prevent stdin conflict
    opts?.onEnter?.()

    const wasRaw = process.stdin.isRaw
    process.stdin.setRawMode(true)
    process.stdin.resume()

    const onData = (buf: Buffer) => {
      const s = buf.toString('utf-8')
      if (s === ' ' || s === '\r' || s === '\n') {
        process.stdin.off('data', onData)
        if (wasRaw !== undefined) process.stdin.setRawMode(wasRaw)
        process.stdout.write('\n')
        // Restore global keybinds
        opts?.onExit?.()
        resolve()
        return
      }
      if (s === '\x03') {
        process.stdin.off('data', onData)
        if (wasRaw !== undefined) process.stdin.setRawMode(wasRaw)
        opts?.onExit?.()
        if (opts?.onAbort) {
          opts.onAbort()
          resolve()
          return
        }
        process.stdout.write('\n\nCouncil adjourned by user.\n')
        process.exit(0)
      }
    }

    process.stdin.on('data', onData)
  })
}
