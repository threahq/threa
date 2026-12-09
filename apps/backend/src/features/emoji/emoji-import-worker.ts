import pLimit from "p-limit"
import type { JobHandler, OnDLQHook } from "@threahq/backend-common"
import type { EmojiImportReadJobData, EmojiImportStageJobData, EmojiImportSweepJobData } from "../../lib/queue"
import { EMOJI_IMPORT_FAILURES } from "@threahq/types"
import { failEmojiImport, failEmojiImportItem, type EmojiImportService } from "./emoji-import-service"

const MAX_PARALLEL_STAGES = 3

export function createEmojiImportReadWorker(deps: {
  emojiImportService: EmojiImportService
}): JobHandler<EmojiImportReadJobData> {
  return async (job) => {
    await deps.emojiImportService.read(job.data.workspaceId, job.data.importId)
  }
}

export function createEmojiImportReadOnDLQ(): OnDLQHook<EmojiImportReadJobData> {
  return async (querier, job) => {
    await failEmojiImport(querier, job.data.workspaceId, job.data.importId, EMOJI_IMPORT_FAILURES.FAILED)
  }
}

export function createEmojiImportStageWorker(deps: {
  emojiImportService: EmojiImportService
}): JobHandler<EmojiImportStageJobData> {
  const limit = pLimit(MAX_PARALLEL_STAGES)
  return (job) => limit(() => deps.emojiImportService.stage(job.data.workspaceId, job.data.emojiId))
}

export function createEmojiImportStageOnDLQ(): OnDLQHook<EmojiImportStageJobData> {
  return async (querier, job) => {
    await failEmojiImportItem(querier, job.data.workspaceId, job.data.emojiId, EMOJI_IMPORT_FAILURES.FETCH_FAILED)
  }
}

export function createEmojiImportSweepWorker(deps: {
  emojiImportService: EmojiImportService
}): JobHandler<EmojiImportSweepJobData> {
  return async () => {
    await deps.emojiImportService.sweep()
  }
}
