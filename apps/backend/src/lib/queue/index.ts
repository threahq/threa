import type { PoolClient } from "pg"
import { enqueueQueuedJob, type EnqueueQueuedJobParams, type QueueManager } from "@threahq/backend-common"
import type { JobDataMap, JobQueueName } from "./job-queue"

export {
  JobQueues,
  type JobQueueName,
  type JobDataMap,
  type PersonaAgentJobData,
  type DynamicNamingEvaluateJobData,
  type AttachmentUploadSweepJobData,
  type CommandExecuteJobData,
  type ImageCaptionJobData,
  type ImageThumbnailJobData,
  type AttachmentEmbeddingJobData,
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
