interface ShutdownTimers {
  setTimeout: (callback: () => void, ms: number) => { unref?: () => void }
  clearTimeout: (handle: unknown) => void
}

export interface ShutdownWatchdogOptions {
  shutdown: () => Promise<void>
  timeoutMs: number
  onComplete: () => void
  onTimeout: () => void
  timers?: ShutdownTimers
}

export async function runWithShutdownWatchdog(options: ShutdownWatchdogOptions): Promise<void> {
  const { shutdown, timeoutMs, onComplete, onTimeout } = options
  const timers: ShutdownTimers = options.timers ?? {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }

  let settled = false
  const handle = timers.setTimeout(() => {
    if (settled) return
    settled = true
    onTimeout()
  }, timeoutMs)
  handle.unref?.()

  try {
    await shutdown()
  } finally {
    timers.clearTimeout(handle)
    if (!settled) {
      settled = true
      onComplete()
    }
  }
}
