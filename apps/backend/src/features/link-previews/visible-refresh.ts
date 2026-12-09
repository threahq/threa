import { logger, type Job, type JobHandler } from "@threahq/backend-common"
import { GITHUB_PREVIEW_TYPES } from "@threahq/types"
import type { ThreaQueueManager } from "../../lib/queue"
import { JobQueues } from "../../lib/queue"
import type { LinkPreviewVisibleRefreshJobData } from "../../lib/queue/job-queue"
import { refreshLinkPreview, type RefreshLinkPreviewDeps } from "./refresh"

const log = logger.child({ module: "link-preview-visible-refresh" })

export const VISIBLE_REFRESH_DEBOUNCE_MS = 15_000

export const VISIBLE_REFRESH_MAX_IDS = 50

export const VISIBLE_REPORT_MIN_INTERVAL_MS = 5_000

const VISIBLE_REFRESHABLE_PREVIEW_TYPES: ReadonlySet<string> = new Set(GITHUB_PREVIEW_TYPES)

export function visibleRefreshQueueId(workspaceId: string, previewId: string, nowMs: number): string {
  return `queue_lpviz_${workspaceId}_${previewId}_b${Math.floor(nowMs / VISIBLE_REFRESH_DEBOUNCE_MS)}`
}

export async function enqueueVisiblePreviewRefreshes(
  jobQueue: Pick<ThreaQueueManager, "send">,
  workspaceId: string,
  previewIds: string[]
): Promise<void> {
  const now = Date.now()
  await Promise.all(
    previewIds.map(async (previewId) => {
      try {
        await jobQueue.send(
          JobQueues.LINK_PREVIEW_VISIBLE_REFRESH,
          { workspaceId, previewId },
          { messageId: visibleRefreshQueueId(workspaceId, previewId, now) }
        )
      } catch (error) {
        log.debug({ err: error, workspaceId, previewId }, "Failed to enqueue visible preview refresh; dropping")
      }
    })
  )
}

export function createLinkPreviewVisibleRefreshWorker(
  deps: RefreshLinkPreviewDeps
): JobHandler<LinkPreviewVisibleRefreshJobData> {
  return async (job: Job<LinkPreviewVisibleRefreshJobData>) => {
    const { workspaceId, previewId } = job.data

    const preview = await deps.linkPreviewService.getPreviewById(workspaceId, previewId)
    if (!preview || preview.status !== "completed") return
    if (!preview.previewType || !VISIBLE_REFRESHABLE_PREVIEW_TYPES.has(preview.previewType)) return

    const result = await refreshLinkPreview(deps, {
      workspaceId,
      previewId,
      debounceMs: VISIBLE_REFRESH_DEBOUNCE_MS,
      conditional: true,
    })
    log.debug(
      { workspaceId, previewId, refreshed: result.refreshed },
      `Visible preview refresh ${result.refreshed ? "applied" : `skipped (${result.reason})`}`
    )
  }
}
