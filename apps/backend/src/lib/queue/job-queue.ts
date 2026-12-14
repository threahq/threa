import { AgentTriggers, type AgentSessionRerunContext, type JSONContent } from "@threahq/types"
import { BackfillQueues, type BackfillChunkJobData, type BackfillPlanJobData } from "@threahq/backend-common"
import { z } from "zod"
import { MemoryJobQueues, type MemoryJobDataMap } from "@threahq/memory"
import type { DynamicNamingEvaluateJobData } from "./dynamic-naming-contract"
export type { DynamicNamingEvaluateJobData } from "./dynamic-naming-contract"

export const JobQueues = {
  ...MemoryJobQueues,
  PERSONA_AGENT: "persona.agent",
  DYNAMIC_NAMING_EVALUATE: "dynamic-naming.evaluate",
  ATTACHMENT_UPLOAD_SWEEP: "attachment.upload-sweep",
  COMMAND_EXECUTE: "command.execute",
  IMAGE_CAPTION: "image.caption",
  IMAGE_THUMBNAIL: "image.thumbnail",
  PDF_PREPARE: "pdf.prepare",
  PDF_PROCESS_PAGE: "pdf.process_page",
  PDF_ASSEMBLE: "pdf.assemble",
  TEXT_PROCESS: "text.process",
  WORD_PROCESS: "word.process",
  EXCEL_PROCESS: "excel.process",
  ATTACHMENT_EMBED: "attachment.embed",
  AVATAR_PROCESS: "avatar.process",
  EMOJI_IMPORT_READ: "emoji.import-read",
  EMOJI_IMPORT_STAGE: "emoji.import-stage",
  EMOJI_IMPORT_SWEEP: "emoji.import-sweep",
  LINK_PREVIEW_EXTRACT: "link_preview.extract",
  VIDEO_TRANSCODE_SUBMIT: "video.transcode_submit",
  VIDEO_TRANSCODE_CHECK: "video.transcode_check",
  AUDIO_PROCESS: "audio.process",
  VIDEO_STORYBOARD: "video.storyboard",
  SAVED_REMINDER_FIRE: "saved.reminder_fire",
  SCHEDULED_MESSAGE_SEND: "scheduled_message.send",
  AGENT_FOLLOW_UP_FIRE: "agent.follow_up_fire",
  AGENT_EPISODE_SUMMARIZE: "agent.episode_summarize",
  AGENT_REFLECTIVE_CAPTURE: "agent.reflective_capture",
  CONTEXT_BAG_PRECOMPUTE: "context_bag.precompute",
  BACKFILL_PLAN: BackfillQueues.PLAN,
  BACKFILL_CHUNK: BackfillQueues.CHUNK,
  GITHUB_WEBHOOK_PROCESS: "github_webhook.process",
  GITHUB_PREVIEW_REFRESH: "github_preview.refresh",
  LINK_PREVIEW_VISIBLE_REFRESH: "link_preview.visible-refresh",
  LINK_FAVICON_ENSURE: "link_favicon.ensure",
  PUSH_DELIVER: "push.deliver",
  PUSH_SESSION_EXPIRED: "push.session_expired",
  STREAM_CONNECTION_PULL: "stream_connection.pull",
  STREAM_CONNECTION_SWEEP: "stream_connection.sweep",
  STREAM_CONNECTION_COPY_ATTACHMENT: "stream_connection.copy_attachment",
  STREAM_CONNECTION_PROFILES: "stream_connection.profiles",
  DOC_ACTIVITY_ROLLUP: "doc.activity-rollup",
  DOC_MENTION_SETTLE: "doc.mention-settle",
  PUBLIC_API_IDEMPOTENCY_SWEEP: "public_api.idempotency-sweep",
} as const

export type JobQueueName = (typeof JobQueues)[keyof typeof JobQueues]

export interface PersonaAgentJobData {
  workspaceId: string
  streamId: string
  messageId: string
  personaId: string
  triggeredBy: string
  trigger?: typeof AgentTriggers.MENTION
  supersedesSessionId?: string
  rerunContext?: AgentSessionRerunContext
  followUpId?: string
  personaDraftId?: string
  subagentRunId?: string
  onboardingGreeting?: true
}

export interface AgentFollowUpFireJobData {
  workspaceId: string
  followUpId: string
}

export interface AgentEpisodeSummarizeJobData {
  workspaceId: string
  sessionId: string
}

export interface AgentReflectiveCaptureJobData {
  workspaceId: string
  sessionId: string
}

export interface AttachmentUploadSweepJobData {
  workspaceId: string
}

export interface PublicApiIdempotencySweepJobData {
  workspaceId: string
}

export interface StreamConnectionPullJobData {
  workspaceId: string
  connectionId: string
}

export interface StreamConnectionSweepJobData {
  workspaceId: string
}

export interface StreamConnectionProfilesJobData {
  workspaceId: string
  connectionId: string
}

export interface StreamConnectionCopyAttachmentJobData {
  workspaceId: string
  connectionId: string
  attachmentId: string
}

export interface CommandExecuteJobData {
  commandId: string
  commandName: string
  args: string
  workspaceId: string
  streamId: string
  userId: string
}

export interface ImageCaptionJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  mimeType: string
  storagePath: string
}

export interface ImageThumbnailJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  mimeType: string
  storagePath: string
}

export interface PdfPrepareJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  storagePath: string
}

export interface PdfProcessPageJobData {
  attachmentId: string
  workspaceId: string
  pageNumber: number
  pdfJobId: string
}

export interface PdfAssembleJobData {
  attachmentId: string
  workspaceId: string
  pdfJobId: string
}

export interface TextProcessJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  storagePath: string
}

export interface WordProcessJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  storagePath: string
}

export interface ExcelProcessJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  storagePath: string
}

export interface AttachmentEmbeddingJobData {
  attachmentId: string
  workspaceId: string
}

export interface AvatarProcessJobData {
  workspaceId: string
  avatarUploadId: string
}

export interface EmojiImportReadJobData {
  workspaceId: string
  importId: string
}

export interface EmojiImportStageJobData {
  workspaceId: string
  importId: string
  emojiId: string
}

export interface EmojiImportSweepJobData {
  workspaceId: string
}

export interface LinkPreviewExtractJobData {
  workspaceId: string
  streamId: string
  messageId: string
  contentJson: JSONContent
  isEdit?: boolean
}

export interface VideoTranscodeSubmitJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  storagePath: string
}

export interface AudioProcessJobData {
  attachmentId: string
  workspaceId: string
  filename: string
  storagePath: string
}

export interface VideoStoryboardJobData {
  attachmentId: string
  workspaceId: string
}

export interface VideoTranscodeCheckJobData {
  attachmentId: string
  workspaceId: string
}

export interface PushDeliverJobData {
  workspaceId: string
  deliveryId: string
  attempt: number
  sourceStreamId: string | null
  abandonedClaims?: number
}

export interface PushSessionExpiredJobData {
  workspaceId: string
  subscriptionId: string
  generation: number
}

export interface SavedReminderFireJobData {
  workspaceId: string
  userId: string
  savedMessageId: string
}

export interface ScheduledMessageSendJobData {
  workspaceId: string
  userId: string
  scheduledMessageId: string
}

export interface ContextBagPrecomputeJobData {
  workspaceId: string
  streamId: string
  bagId: string
}

export interface GithubWebhookProcessJobData {
  workspaceId: string
  deliveryGuid: string
  eventType: string
  action: string | null
  installationId: string | null
  repositoryFullName: string | null
  payload: Record<string, unknown>
}

export interface GithubPreviewRefreshJobData {
  workspaceId: string
  previewId: string
  attempt?: number
  retryCycleId?: string
  hop?: number
}

export interface LinkPreviewVisibleRefreshJobData {
  workspaceId: string
  previewId: string
}

export interface LinkFaviconEnsureJobData {
  workspaceId: string
  pageUrl: string
  docId?: string
}

export const DocActivityRollupJobSchema = z.object({
  workspaceId: z.string().min(1),
  docId: z.string().min(1),
  hop: z.number().int().nonnegative().optional(),
})
export type DocActivityRollupJobData = z.infer<typeof DocActivityRollupJobSchema>

export const DocMentionSettleJobSchema = z.object({
  workspaceId: z.string().min(1),
  docId: z.string().min(1),
  actorId: z.string().min(1),
  hop: z.number().int().nonnegative().optional(),
})
export type DocMentionSettleJobData = z.infer<typeof DocMentionSettleJobSchema>

export interface JobDataMap extends MemoryJobDataMap {
  [JobQueues.PERSONA_AGENT]: PersonaAgentJobData
  [JobQueues.DYNAMIC_NAMING_EVALUATE]: DynamicNamingEvaluateJobData
  [JobQueues.ATTACHMENT_UPLOAD_SWEEP]: AttachmentUploadSweepJobData
  [JobQueues.COMMAND_EXECUTE]: CommandExecuteJobData
  [JobQueues.IMAGE_CAPTION]: ImageCaptionJobData
  [JobQueues.IMAGE_THUMBNAIL]: ImageThumbnailJobData
  [JobQueues.PDF_PREPARE]: PdfPrepareJobData
  [JobQueues.PDF_PROCESS_PAGE]: PdfProcessPageJobData
  [JobQueues.PDF_ASSEMBLE]: PdfAssembleJobData
  [JobQueues.TEXT_PROCESS]: TextProcessJobData
  [JobQueues.WORD_PROCESS]: WordProcessJobData
  [JobQueues.EXCEL_PROCESS]: ExcelProcessJobData
  [JobQueues.ATTACHMENT_EMBED]: AttachmentEmbeddingJobData
  [JobQueues.AVATAR_PROCESS]: AvatarProcessJobData
  [JobQueues.EMOJI_IMPORT_READ]: EmojiImportReadJobData
  [JobQueues.EMOJI_IMPORT_STAGE]: EmojiImportStageJobData
  [JobQueues.EMOJI_IMPORT_SWEEP]: EmojiImportSweepJobData
  [JobQueues.LINK_PREVIEW_EXTRACT]: LinkPreviewExtractJobData
  [JobQueues.VIDEO_TRANSCODE_SUBMIT]: VideoTranscodeSubmitJobData
  [JobQueues.VIDEO_TRANSCODE_CHECK]: VideoTranscodeCheckJobData
  [JobQueues.AUDIO_PROCESS]: AudioProcessJobData
  [JobQueues.VIDEO_STORYBOARD]: VideoStoryboardJobData
  [JobQueues.SAVED_REMINDER_FIRE]: SavedReminderFireJobData
  [JobQueues.PUSH_DELIVER]: PushDeliverJobData
  [JobQueues.PUSH_SESSION_EXPIRED]: PushSessionExpiredJobData
  [JobQueues.SCHEDULED_MESSAGE_SEND]: ScheduledMessageSendJobData
  [JobQueues.AGENT_FOLLOW_UP_FIRE]: AgentFollowUpFireJobData
  [JobQueues.AGENT_EPISODE_SUMMARIZE]: AgentEpisodeSummarizeJobData
  [JobQueues.AGENT_REFLECTIVE_CAPTURE]: AgentReflectiveCaptureJobData
  [JobQueues.CONTEXT_BAG_PRECOMPUTE]: ContextBagPrecomputeJobData
  [JobQueues.BACKFILL_PLAN]: BackfillPlanJobData
  [JobQueues.BACKFILL_CHUNK]: BackfillChunkJobData
  [JobQueues.GITHUB_WEBHOOK_PROCESS]: GithubWebhookProcessJobData
  [JobQueues.GITHUB_PREVIEW_REFRESH]: GithubPreviewRefreshJobData
  [JobQueues.LINK_PREVIEW_VISIBLE_REFRESH]: LinkPreviewVisibleRefreshJobData
  [JobQueues.LINK_FAVICON_ENSURE]: LinkFaviconEnsureJobData
  [JobQueues.STREAM_CONNECTION_PULL]: StreamConnectionPullJobData
  [JobQueues.STREAM_CONNECTION_SWEEP]: StreamConnectionSweepJobData
  [JobQueues.STREAM_CONNECTION_COPY_ATTACHMENT]: StreamConnectionCopyAttachmentJobData
  [JobQueues.STREAM_CONNECTION_PROFILES]: StreamConnectionProfilesJobData
  [JobQueues.DOC_ACTIVITY_ROLLUP]: DocActivityRollupJobData
  [JobQueues.DOC_MENTION_SETTLE]: DocMentionSettleJobData
  [JobQueues.PUBLIC_API_IDEMPOTENCY_SWEEP]: PublicApiIdempotencySweepJobData
}
