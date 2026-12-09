import { logger, type Job, type JobHandler } from "@threahq/backend-common"
import type { ThreaQueueManager } from "../../lib/queue"
import { JobQueues } from "../../lib/queue"
import type { GithubPreviewRefreshJobData } from "../../lib/queue/job-queue"
import { DEFAULT_REFRESH_DEBOUNCE_MS, refreshLinkPreview, type RefreshLinkPreviewDeps } from "../link-previews"

const log = logger.child({ module: "github-preview-refresh" })

const TRAILING_REFRESH_BUFFER_MS = 500

const FETCH_EMPTY_RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const
const FETCH_EMPTY_RETRY_CYCLE_MS = 10 * 60_000

export interface GithubPreviewRefreshDeps extends RefreshLinkPreviewDeps {
  jobQueue: Pick<ThreaQueueManager, "send">
}

export function githubPreviewRefreshQueueId(
  workspaceId: string,
  previewId: string,
  refreshVersion: number,
  hop = 0
): string {
  const base = `queue_ghprev_${workspaceId}_${previewId}_v${refreshVersion}`
  return hop > 0 ? `${base}_h${hop}` : base
}

const MAX_TRAILING_HOPS = 5

export function githubPreviewRefreshRetryQueueId(
  workspaceId: string,
  previewId: string,
  refreshVersion: number,
  retryCycleId: string,
  attempt: number
): string {
  return `queue_ghprev_retry_${workspaceId}_${previewId}_v${refreshVersion}_${retryCycleId}_${attempt}`
}

export async function refreshGithubPreviewWithTrailing(
  deps: GithubPreviewRefreshDeps,
  params: {
    workspaceId: string
    previewId: string
    attempt?: number
    retryCycleId?: string
    hop?: number
    isTrailing?: boolean
  }
): Promise<void> {
  const { workspaceId, previewId } = params
  const result = await refreshLinkPreview(deps, { workspaceId, previewId })
  if (result.refreshed || result.reason === "not_found") return
  if (result.reason === "not_modified") return

  if (result.reason === "debounced" || result.reason === "conflict") {
    const processAfter =
      result.reason === "debounced"
        ? new Date(Date.now() + result.retryAfterMs + TRAILING_REFRESH_BUFFER_MS)
        : new Date(
            (result.fetchedAt?.getTime() ?? Date.now()) + DEFAULT_REFRESH_DEBOUNCE_MS + TRAILING_REFRESH_BUFFER_MS
          )
    const nextHop = params.isTrailing ? (params.hop ?? 0) + 1 : 0
    if (nextHop > MAX_TRAILING_HOPS) {
      log.warn(
        { workspaceId, previewId, hop: nextHop },
        "Giving up trailing GitHub preview refresh after too many debounce hops (clock skew?)"
      )
      return
    }
    const messageId = githubPreviewRefreshQueueId(workspaceId, previewId, result.refreshVersion, nextHop)

    await deps.jobQueue.send(
      JobQueues.GITHUB_PREVIEW_REFRESH,
      { workspaceId, previewId, hop: nextHop },
      { processAfter, messageId }
    )
    log.debug(
      { workspaceId, previewId, messageId, processAfter, reason: result.reason },
      "Scheduled trailing GitHub preview refresh"
    )
    return
  }

  const attempt = params.attempt ?? 0
  if (attempt >= FETCH_EMPTY_RETRY_DELAYS_MS.length) {
    log.warn({ workspaceId, previewId, attempt }, "Giving up GitHub preview refresh after repeated empty fetches")
    return
  }

  const nextAttempt = attempt + 1
  const retryCycleId = params.retryCycleId ?? Math.floor(Date.now() / FETCH_EMPTY_RETRY_CYCLE_MS).toString(36)
  const processAfter = new Date(Date.now() + FETCH_EMPTY_RETRY_DELAYS_MS[attempt]!)
  const messageId = githubPreviewRefreshRetryQueueId(
    workspaceId,
    previewId,
    result.refreshVersion,
    retryCycleId,
    nextAttempt
  )

  await deps.jobQueue.send(
    JobQueues.GITHUB_PREVIEW_REFRESH,
    { workspaceId, previewId, attempt: nextAttempt, retryCycleId },
    { processAfter, messageId }
  )
  log.debug(
    { workspaceId, previewId, messageId, processAfter, attempt: nextAttempt },
    "Scheduled trailing GitHub preview refresh (fetch failed)"
  )
}

export function createGithubPreviewRefreshWorker(
  deps: GithubPreviewRefreshDeps
): JobHandler<GithubPreviewRefreshJobData> {
  return async (job: Job<GithubPreviewRefreshJobData>) => {
    await refreshGithubPreviewWithTrailing(deps, {
      workspaceId: job.data.workspaceId,
      previewId: job.data.previewId,
      attempt: job.data.attempt,
      retryCycleId: job.data.retryCycleId,
      hop: job.data.hop,
      isTrailing: true,
    })
  }
}
