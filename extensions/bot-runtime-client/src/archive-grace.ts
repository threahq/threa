/** An unarchive inside this window reattaches the live agent in place; shared so every runtime winds down on the same grace. */
export const ARCHIVE_RESTORE_GRACE_MS = 5 * 60 * 1000
/** Reattach-probe cadence while detached. Bounded by the grace window, so it cannot become a quota burn. */
export const ARCHIVE_RESTORE_PROBE_MS = 45_000
/** Poll cadence while the `/bot` socket is up, a backstop for dropped pushes; also the longest a runtime may take to notice an unpushed archive. */
export const WS_BACKSTOP_POLL_MS = 15 * 60 * 1000

/** Effects for the archive → grace → wind-down state machine: an archive schedules a terminal wind-down that an unarchive inside the grace cancels. */

export interface ArchiveGraceHooks {
  /** `undefined` means "could not tell" (transient failure, missing scope, outage) and never detaches. */
  isArchived(rootStreamId: string): Promise<boolean | undefined>
  /** Tries to revive this runtime's link: `true` once reattached, `false` while still archived. Throwing counts as `false`. */
  reattach(rootStreamId: string): Promise<boolean>
  /** Detach effects: go offline, suspend claiming, pull the poll onto {@link probeDelayMs}. */
  onDetached(rootStreamId: string, graceMs: number): Promise<void> | void
  /** Reattach effects: back to available, resume claiming. */
  onReattached(rootStreamId: string): Promise<void> | void
  /**
   * Terminal: hand the worktree to harnessd ({@link markHarnessLinkWoundDown}) and take the window down. Never remove
   * the worktree here; only harnessd holds the lock a concurrent revive also takes.
   */
  onWindDown(rootStreamId: string): Promise<void> | void
  log(message: string): void
}

export interface ArchiveGraceOptions {
  /** Defaults to {@link ARCHIVE_RESTORE_GRACE_MS}. */
  graceMs?: number
}

interface Pending {
  rootStreamId: string
  deadline: ReturnType<typeof setTimeout>
}

export class ArchiveGraceController {
  private pending: Pending | undefined
  private probing = false
  private stopped = false
  private transitions = 0
  private readonly graceMs: number

  constructor(
    private readonly hooks: ArchiveGraceHooks,
    options: ArchiveGraceOptions = {}
  ) {
    this.graceMs = options.graceMs ?? ARCHIVE_RESTORE_GRACE_MS
  }

  /** Detached and waiting out the grace: claims must stay suspended while this is true. */
  get detached(): boolean {
    return this.pending !== undefined
  }

  get pendingRootStreamId(): string | undefined {
    return this.pending?.rootStreamId
  }

  /**
   * Bumped on every attach/detach transition. Snapshot it before an in-flight request and drop the result if it moved,
   * or a link created before an archive is committed after it.
   */
  get generation(): number {
    return this.transitions
  }

  /** Poll cadence while detached, scaled so several probes fit inside the grace. */
  get probeDelayMs(): number {
    return Math.min(ARCHIVE_RESTORE_PROBE_MS, Math.max(Math.floor(this.graceMs / 4), 10))
  }

  /** Callers must first scope the event to their own runtime session and current root: a stale event must never wind down the scratchpad now linked. */
  async archived(rootStreamId: string): Promise<void> {
    if (this.stopped || this.pending) return
    const pending: Pending = {
      rootStreamId,
      deadline: setTimeout(() => void this.windDown(pending), this.graceMs),
    }
    this.pending = pending
    this.transitions += 1
    this.hooks.log(
      `scratchpad ${rootStreamId} archived — detaching (reattaches if unarchived within ${Math.round(this.graceMs / 1000)}s)`
    )
    await this.hooks.onDetached(rootStreamId, this.graceMs)
  }

  /** Revives the link and cancels the wind-down; a transient failure stays detached so the probe retries within the window. */
  async restored(): Promise<void> {
    const pending = this.pending
    if (this.stopped || !pending) return
    clearTimeout(pending.deadline)
    pending.deadline = setTimeout(() => void this.windDown(pending), this.graceMs)
    await this.attemptReattach(pending)
  }

  /** Poll-tick backstop for the unreplayed `bot:session_archived` push: re-derives from the server and drives whichever direction applies. */
  async probe(currentRootStreamId: string | undefined): Promise<void> {
    if (this.stopped || this.probing) return
    this.probing = true
    try {
      const pending = this.pending
      if (pending) {
        await this.attemptReattach(pending)
        return
      }
      if (!currentRootStreamId) return
      const archived = await this.hooks.isArchived(currentRootStreamId)
      if (archived !== true) return
      if (this.stopped || this.pending) return
      this.hooks.log(`archive backstop: ${currentRootStreamId} is archived with no push received`)
      await this.archived(currentRootStreamId)
    } catch (error) {
      this.hooks.log(`archive probe failed: ${describe(error)}`)
    } finally {
      this.probing = false
    }
  }

  /** Teardown. Disarms the deadline so a shutting-down runtime cannot wind down behind itself. */
  stop(): void {
    this.stopped = true
    if (this.pending) clearTimeout(this.pending.deadline)
    this.pending = undefined
  }

  private async attemptReattach(pending: Pending): Promise<void> {
    let reattached = false
    try {
      reattached = await this.hooks.reattach(pending.rootStreamId)
    } catch (error) {
      this.hooks.log(`reattach failed, staying detached: ${describe(error)}`)
      return
    }
    if (!reattached || this.stopped || this.pending !== pending) return
    clearTimeout(pending.deadline)
    this.pending = undefined
    this.transitions += 1
    this.hooks.log(`scratchpad ${pending.rootStreamId} restored — reattached`)
    await this.hooks.onReattached(pending.rootStreamId)
  }

  private async windDown(pending: Pending): Promise<void> {
    if (this.stopped || this.pending !== pending) return
    clearTimeout(pending.deadline)
    this.pending = undefined
    this.transitions += 1
    this.hooks.log(`scratchpad ${pending.rootStreamId} stayed archived — winding down`)
    try {
      await this.hooks.onWindDown(pending.rootStreamId)
    } catch (error) {
      this.hooks.log(`wind-down failed: ${describe(error)}`)
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
