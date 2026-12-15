export interface RestoreWatcher {
  disconnect(): void
}

export interface DormantLinkOptions {
  runtimeSessionId: string
  /**
   * Opens a socket that links nothing and holds no presence. `nudge` fires each time it connects (without a session
   * id), and on a restore or queued work naming a session.
   */
  watch: (nudge: (runtimeSessionId?: string) => void) => RestoreWatcher
  isArchived: (rootStreamId: string) => Promise<boolean>
  /** Links the session to the restored scratchpad again; throws when it cannot. */
  revive: (rootStreamId: string) => Promise<void>
  /** True from a turn's claim until its run ends, and while a run T3 started by itself is followed. */
  isBusy: () => boolean
  /** The scratchpad a wind-down would leave, or undefined when the session can't wind down now. */
  windDownTarget: () => string | undefined
  windDown: () => Promise<void>
  /** Posts the wound-down session's last presence on its behalf, so messages and commands still reach it. */
  holdPresence: () => Promise<void>
  /**
   * Runs once after the wind-down, instead of the first held presence: true when it stopped this process, and this
   * link then does nothing more; false holds presence in-process as without it.
   */
  stopAfterWindDown?: (rootStreamId: string) => boolean
  /** The wound-down session's scratchpad was archived; its archive push went to the ended session, never the watcher. */
  archivedWhileIdle: (rootStreamId: string) => void
  idleAfterMs: number
  now?: () => number
  log: (message: string) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Relinks the session once the archived scratchpad is restored, or once a message or command arrives after an idle
 * wind-down. Each nudge rechecks the scratchpad: a missed restore push is caught on the next reconnect or message, a
 * failed wake retries every tick, and a failed presence hold relinks. A push missed while the watcher was down names
 * no one afterwards, so an idle session links on the reconnect to claim what queued, and winds down on the next tick
 * when nothing did.
 */
export class DormantLink {
  private watcher: RestoreWatcher | undefined
  private rootStreamId: string | undefined
  /** `pending`: idle, the session still up until the watcher is subscribed. */
  private mode: "archived" | "pending" | "idle" | undefined
  private idleSince = 0
  private wanted = false
  /** Whether any wake since the link went dormant was for use, not only a reconnect. */
  private used = false
  /** The wind-down and held presence in flight; a revive waits for them, or their writes would land on the new link. */
  private settling: Promise<void> = Promise.resolve()
  private waking: Promise<void> | undefined
  private nudged = false
  private stopped = false
  private readonly now: () => number
  private lastActive: number

  constructor(private readonly options: DormantLinkOptions) {
    this.now = options.now ?? Date.now
    this.lastActive = this.now()
  }

  get archived(): boolean {
    return this.mode === "archived"
  }

  sleep(rootStreamId: string): void {
    this.enter(rootStreamId, "archived")
  }

  touch(): void {
    this.lastActive = this.now()
  }

  /** Runs once a minute: winds an idle session down, and keeps a wound-down session's presence fresh. */
  async tick(): Promise<void> {
    if (this.stopped) return
    if (this.rootStreamId) {
      if (this.wanted && !this.waking) void this.wake({ used: false })
      if (this.mode === "idle" && !this.waking) await this.holdUnlessArchived(this.rootStreamId)
      return
    }
    if (this.options.isBusy()) return this.touch()
    if (this.now() - this.lastActive < this.options.idleAfterMs) return
    const rootStreamId = this.options.windDownTarget()
    if (!rootStreamId) return
    this.idleSince = this.lastActive
    this.enter(rootStreamId, "pending")
  }

  async ensureAwake(): Promise<boolean> {
    if (this.stopped || this.mode === "archived") return false
    this.touch()
    if (this.mode === "pending") this.leave()
    else if (this.rootStreamId) await this.wake()
    await this.settling
    return !this.stopped && !this.rootStreamId
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.watcher?.disconnect()
    this.watcher = undefined
    await this.waking
    await this.settling
  }

  private enter(rootStreamId: string, mode: "archived" | "pending"): void {
    if (this.stopped) return
    this.rootStreamId = rootStreamId
    this.mode = mode
    this.watcher?.disconnect()
    this.watcher = this.options.watch((runtimeSessionId) => {
      if (this.mode === "pending") {
        if (runtimeSessionId === undefined) void this.windDown()
        return
      }
      if (runtimeSessionId === undefined || runtimeSessionId === this.options.runtimeSessionId) {
        const reconnectOnly = runtimeSessionId === undefined && this.mode === "idle"
        void this.wake({ used: !reconnectOnly })
      }
    })
  }

  private async windDown(): Promise<void> {
    if (this.stopped) return
    if (this.options.isBusy() || this.lastActive !== this.idleSince) return this.leave()
    this.mode = "idle"
    this.options.log(
      `idle for ${Math.round(this.options.idleAfterMs / 60_000)} min; winding down until scratchpad ${this.rootStreamId} is used`
    )
    this.settling = this.options
      .windDown()
      .catch((error) => this.options.log(`winding down failed: ${messageOf(error)}`))
    await this.hold(this.options.stopAfterWindDown)
  }

  private leave(): void {
    this.watcher?.disconnect()
    this.watcher = undefined
    this.rootStreamId = undefined
    this.mode = undefined
    this.wanted = false
    this.used = false
  }

  private async holdUnlessArchived(rootStreamId: string): Promise<void> {
    let archived = false
    try {
      archived = await this.options.isArchived(rootStreamId)
    } catch (error) {
      this.options.log(`could not check whether idle scratchpad ${rootStreamId} is archived: ${messageOf(error)}`)
    }
    if (this.mode !== "idle" || this.stopped || this.waking || this.rootStreamId !== rootStreamId) return
    if (!archived) return this.hold()
    this.options.log(`scratchpad ${rootStreamId} archived while idle`)
    this.options.archivedWhileIdle(rootStreamId)
  }

  private hold(stopInstead?: (rootStreamId: string) => boolean): Promise<void> {
    this.settling = this.settling.then(async () => {
      const rootStreamId = this.rootStreamId
      if (stopInstead && rootStreamId && this.mode === "idle" && !this.wanted && !this.stopped) {
        if (stopInstead(rootStreamId)) return void this.stop()
      }
      try {
        await this.options.holdPresence()
      } catch (error) {
        this.options.log(`holding presence failed: ${messageOf(error)}; linking again`)
        void this.wake()
      }
    })
    return this.settling
  }

  /** `used`: the scratchpad was asked for, which restarts the idle clock; a reconnect or a retry alone does not. */
  private wake({ used } = { used: true }): Promise<void> {
    this.wanted = true
    this.nudged = true
    if (used) this.used = true
    this.waking ??= (async () => {
      while (this.nudged && this.rootStreamId && !this.stopped) {
        this.nudged = false
        await this.tryWake(this.rootStreamId)
      }
    })().finally(() => {
      this.waking = undefined
    })
    return this.waking
  }

  private async tryWake(rootStreamId: string): Promise<void> {
    let archived: boolean
    try {
      archived = await this.options.isArchived(rootStreamId)
    } catch (error) {
      this.options.log(`could not check whether scratchpad ${rootStreamId} is still archived: ${messageOf(error)}`)
      return
    }
    if (archived) this.wanted = false
    if (archived || this.stopped) return
    this.options.log(`scratchpad ${rootStreamId} wanted again; linking`)
    await this.settling
    try {
      await this.options.revive(rootStreamId)
    } catch (error) {
      this.options.log(`linking scratchpad ${rootStreamId} again failed: ${messageOf(error)}`)
      return
    }
    const used = this.used
    this.leave()
    if (used) this.touch()
  }
}
