import type { ShutdownOptions } from "./session"

function describeError(value: unknown): string {
  if (value instanceof Error) return value.stack ?? value.message
  return String(value)
}

export interface LifecycleProcess {
  /** The host's pid, read once at wiring: after the host dies, `process.ppid` names whoever adopted us. */
  ppid: number
  on(event: string, listener: (arg?: unknown) => void): unknown
  stdin: { on(event: string, listener: (arg?: unknown) => void): unknown }
  stderr: { write(chunk: string): unknown }
  exit(code: number): never
}

export interface LifecycleOptions {
  /** Prefix for shutdown log lines, e.g. "[threa-channel]". */
  logPrefix?: string
  /** Bound on teardown so a hung Threa request can't hold the process past its host's kill grace window. */
  exitGuardMs?: number
  /** Decides whether a closed stdin means the host died or chose to close it. */
  parentAlive?: (pid: number) => boolean
  /** Wait before probing the parent: a host that was just killed may not be reaped yet. */
  parentProbeDelayMs?: number
}

function defaultParentAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Routes every way the process can die through one graceful teardown that marks presence
 * offline and fails the in-flight claim, so the scratchpad is never stranded as busy:
 *  - SIGINT/SIGTERM, including a second Ctrl-C.
 *  - SIGHUP (terminal, SSH or tmux disconnect).
 *  - stdin end/close: the host exited, was killed or was swapped out; exit rather than
 *    linger as an orphan renewing the claim.
 *  - uncaughtException/unhandledRejection: logged, then exit non-zero.
 */
export function wireLifecycle(
  server: { shutdown(options?: ShutdownOptions): Promise<void> },
  host: LifecycleProcess,
  options: LifecycleOptions = {}
): void {
  const logPrefix = options.logPrefix ?? "[threa-remote]"
  const exitGuardMs = options.exitGuardMs ?? 4000
  const parentAlive = options.parentAlive ?? defaultParentAlive
  const parentProbeDelayMs = options.parentProbeDelayMs ?? 250
  const hostPid = host.ppid
  let shuttingDown = false
  const shutdownAndExit = async (code: number, reason: string, shutdown: ShutdownOptions = {}): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    host.stderr.write(`${logPrefix} shutting down (${reason})\n`)
    const guard = setTimeout(() => host.exit(code), exitGuardMs)
    if (guard && typeof guard === "object" && "unref" in guard) (guard as { unref(): void }).unref()
    await server.shutdown(shutdown).catch(() => undefined)
    clearTimeout(guard)
    host.exit(code)
  }

  host.on("SIGINT", () => void shutdownAndExit(0, "SIGINT"))
  host.on("SIGTERM", () => void shutdownAndExit(0, "SIGTERM"))
  host.on("SIGHUP", () => void shutdownAndExit(0, "SIGHUP"))
  const stdinClosed = () => {
    if (shuttingDown) return
    setTimeout(
      () => void shutdownAndExit(0, "stdin closed by parent", { hostGone: !parentAlive(hostPid) }),
      parentProbeDelayMs
    )
  }
  host.stdin.on("end", stdinClosed)
  host.stdin.on("close", stdinClosed)
  host.on("uncaughtException", (error) => {
    host.stderr.write(`${logPrefix} uncaughtException: ${describeError(error)}\n`)
    void shutdownAndExit(1, "uncaughtException")
  })
  host.on("unhandledRejection", (reason) => {
    host.stderr.write(`${logPrefix} unhandledRejection: ${describeError(reason)}\n`)
    void shutdownAndExit(1, "unhandledRejection")
  })
}
