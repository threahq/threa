import { logger } from "../../lib/logger"
import type { PolishOutcome } from "./polish"

export interface PolishSnapshot {
  key: string
  revision: number
  run: (signal: AbortSignal) => Promise<PolishOutcome>
}

const WORTH_RETRYING: ReadonlySet<PolishOutcome["status"]> = new Set(["provider_error", "invalid_output"])

interface ActiveRun {
  snapshot: PolishSnapshot
  controller: AbortController
  outcome: Promise<PolishOutcome>
}

export class PolishScheduler {
  private readonly stopped = new AbortController()
  private readonly canceled = new Promise<PolishOutcome>((resolve) =>
    this.stopped.signal.addEventListener("abort", () => resolve({ status: "canceled" }), { once: true })
  )
  private readonly pending = new Map<string, PolishSnapshot>()
  private active: ActiveRun | null = null

  scheduleLive(snapshot: PolishSnapshot): void {
    this.pending.set(snapshot.key, snapshot)
    if (!this.active) this.startNext()
    else if (this.active.snapshot.key === snapshot.key) this.active.controller.abort()
  }

  async formatFinal(outstanding: () => PolishSnapshot[], maxSettleMs: number): Promise<PolishOutcome[]> {
    this.pending.clear()
    const { active } = this
    if (active && !outstanding().some((snapshot) => isSameWork(snapshot, active))) {
      active.controller.abort()
      const settled = new Promise((resolve) => setTimeout(resolve, maxSettleMs))
      await Promise.race([active.outcome, settled, this.canceled])
    }
    const finish = async (snapshot: PolishSnapshot) => {
      if (active && isSameWork(snapshot, active)) {
        const outcome = await active.outcome
        if (!WORTH_RETRYING.has(outcome.status)) return outcome
      }
      return this.run(snapshot).outcome
    }
    return Promise.all(outstanding().map((snapshot) => Promise.race([finish(snapshot), this.canceled])))
  }

  cancel(): void {
    this.pending.clear()
    this.stopped.abort()
  }

  private startNext(): void {
    const [next] = this.pending.values()
    if (!next || this.stopped.signal.aborted) return
    this.pending.delete(next.key)
    const active = this.run(next)
    this.active = active
    void active.outcome.then(() => {
      this.active = null
      this.startNext()
    })
  }

  private run(snapshot: PolishSnapshot): ActiveRun {
    const controller = new AbortController()
    const signal = AbortSignal.any([this.stopped.signal, controller.signal])
    const outcome = snapshot.run(signal).catch((err): PolishOutcome => {
      if (!signal.aborted) logger.warn({ err, revision: snapshot.revision }, "Voice polish run failed")
      return { status: "provider_error" }
    })
    return { snapshot, controller, outcome }
  }
}

function isSameWork(snapshot: PolishSnapshot, run: ActiveRun): boolean {
  return (
    !run.controller.signal.aborted && run.snapshot.key === snapshot.key && run.snapshot.revision === snapshot.revision
  )
}
