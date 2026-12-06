import type { PoolClient } from "pg"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { enqueueQueuedJob, type EnqueueQueuedJobParams, type QueueManager } from "@threahq/backend-common"
import type { JobDataMap, JobQueueName } from "./job-queue"

export {
  JobQueues,
  type JobQueueName,
  type JobDataMap,
  type PersonaAgentJobData,
  type DynamicNamingEvaluateJobData,
  type EmbeddingJobData,
  type BoundaryExtractionJobData,
  type ConversationStalenessSweepJobData,
  type AttachmentUploadSweepJobData,
  type MemoBatchCheckJobData,
  type MemoBatchProcessJobData,
  type CommandExecuteJobData,
  type ImageCaptionJobData,
  type ImageThumbnailJobData,
  type AttachmentEmbeddingJobData,
  type ConversationEmbeddingJobData,
  type PdfPrepareJobData,
  type PdfProcessPageJobData,
  type PdfAssembleJobData,
  type TextProcessJobData,
  type WordProcessJobData,
  type ExcelProcessJobData,
  type AvatarProcessJobData,
  type EmojiImportReadJobData,
  type EmojiImportStageJobData,
  type EmojiImportSweepJobData,
  type LinkPreviewExtractJobData,
  type VideoTranscodeSubmitJobData,
  type VideoTranscodeCheckJobData,
  type AudioProcessJobData,
  type VideoStoryboardJobData,
  type SavedReminderFireJobData,
  type PushDeliverJobData,
  type PushSessionExpiredJobData,
  type ScheduledMessageSendJobData,
  type AgentFollowUpFireJobData,
  type AgentEpisodeSummarizeJobData,
  type AgentReflectiveCaptureJobData,
  type ContextBagPrecomputeJobData,
  type GithubWebhookProcessJobData,
  type GithubPreviewRefreshJobData,
  type StreamConnectionPullJobData,
  type StreamConnectionSweepJobData,
  type StreamConnectionCopyAttachmentJobData,
  type StreamConnectionProfilesJobData,
  DocActivityRollupJobSchema,
  type DocActivityRollupJobData,
  DocMentionSettleJobSchema,
  type DocMentionSettleJobData,
} from "./job-queue"

export type ThreaQueueManager = QueueManager<JobDataMap>

export const enqueueThreaJob: <Q extends JobQueueName>(
  client: PoolClient,
  params: EnqueueQueuedJobParams<JobDataMap, Q>
) => Promise<string> = enqueueQueuedJob

/** How long a job blocked by an AI spend limit waits before it asks again. */
const SPEND_DENIAL_DEFER_MS = 30 * 60 * 1000

export function deferSpendDeniedJob(error: Error): number | null {
  return error instanceof AISpendDeniedError ? SPEND_DENIAL_DEFER_MS : null
}
