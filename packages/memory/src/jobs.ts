import type { QueueManager } from "@threahq/backend-common"

export const MemoryJobQueues = {
  BOUNDARY_EXTRACT: "boundary.extract",
  CONVERSATION_STALENESS_SWEEP: "conversation.staleness-sweep",
  CONVERSATION_EMBEDDING_GENERATE: "conversation-embedding.generate",
  MEMO_BATCH_CHECK: "memo.batch-check",
  MEMO_BATCH_PROCESS: "memo.batch-process",
  MESSAGE_EMBEDDING_GENERATE: "embedding.generate",
} as const

export const memoryCronSchedules = [
  { queue: MemoryJobQueues.MEMO_BATCH_CHECK, intervalSeconds: 30 },
  { queue: MemoryJobQueues.CONVERSATION_STALENESS_SWEEP, intervalSeconds: 600 },
] as const

export interface MemoBatchCheckJobData {
  workspaceId: string // Use "system" for system-wide cron job
}

export interface MemoBatchProcessJobData {
  workspaceId: string
  streamId: string
}

export interface BoundaryExtractionJobData {
  messageId: string
  streamId: string
  workspaceId: string
}

export interface ConversationStalenessSweepJobData {
  workspaceId: string // Use "system" for system-wide cron job
}

/**
 * Embed a conversation's topic summary, summary and opening message so it can
 * be found as a search unit of its own. Idempotent: the worker skips when the
 * embedded text's hash is unchanged.
 */
export interface ConversationEmbeddingJobData {
  conversationId: string
  workspaceId: string
}

export interface MessageEmbeddingJobData {
  messageId: string
  workspaceId: string
}

/** The jobs memory enqueues and handles. A host's job map extends this one. */
export interface MemoryJobDataMap {
  [MemoryJobQueues.BOUNDARY_EXTRACT]: BoundaryExtractionJobData
  [MemoryJobQueues.CONVERSATION_STALENESS_SWEEP]: ConversationStalenessSweepJobData
  [MemoryJobQueues.CONVERSATION_EMBEDDING_GENERATE]: ConversationEmbeddingJobData
  [MemoryJobQueues.MEMO_BATCH_CHECK]: MemoBatchCheckJobData
  [MemoryJobQueues.MEMO_BATCH_PROCESS]: MemoBatchProcessJobData
  [MemoryJobQueues.MESSAGE_EMBEDDING_GENERATE]: MessageEmbeddingJobData
}

export type MemoryJobSender = Pick<QueueManager<MemoryJobDataMap>, "send">
