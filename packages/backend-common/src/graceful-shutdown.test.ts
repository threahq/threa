import { describe, expect, mock, test } from "bun:test"
import { runWithShutdownWatchdog } from "./graceful-shutdown"

function makeFakeTimers() {
  let fire: (() => void) | null = null
  let cleared = false
  return {
    trigger: () => fire?.(),
    wasCleared: () => cleared,
    timers: {
      setTimeout: (callback: () => void) => {
        fire = callback
        return { unref: () => {} }
      },
      clearTimeout: () => {
        cleared = true
      },
    },
  }
}

describe("runWithShutdownWatchdog", () => {
  test("fires onTimeout when shutdown overruns the deadline, and ignores a late completion", async () => {
    const fake = makeFakeTimers()
    const onComplete = mock(() => {})
    const onTimeout = mock(() => {})

    let resolveShutdown: () => void = () => {}
    const shutdownPromise = new Promise<void>((resolve) => {
      resolveShutdown = resolve
    })

    const watchdog = runWithShutdownWatchdog({
      shutdown: () => shutdownPromise,
      timeoutMs: 100,
      onComplete,
      onTimeout,
      timers: fake.timers,
    })

    fake.trigger()
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(onComplete).not.toHaveBeenCalled()

    // A shutdown that finally settles after the deadline must not double-fire.
    resolveShutdown()
    await watchdog
    expect(onComplete).not.toHaveBeenCalled()
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })
})
