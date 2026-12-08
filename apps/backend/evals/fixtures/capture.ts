/**
 * Seeds messages and captures them through the production memo pipeline
 * (`MemoService.processBatch`: real classifier, memorizer and embeddings), for
 * suites that measure recall over a captured workspace or capture as a
 * conversation grows.
 */

import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { DecisionsAvailability } from "@threahq/agent-runtime"
import { parseMarkdown } from "@threahq/prosemirror"
import { AuthorTypes, ConversationStatuses } from "@threahq/types"
import type { EvalContext } from "../framework/types"
import { createThreaMemoryHost } from "../../src/features/memos"
import {
  ConversationRepository,
  EmbeddingService,
  MEMO_MAX_FAILED_ATTEMPTS,
  MessageFormatter,
  createMemoService,
  queueMemoConversations,
  type MemoService,
} from "@threahq/memory"
import { EventService } from "../../src/features/messaging"
import { WorkspaceAIResidencyPolicy } from "../../src/features/ai-usage"
import { conversationId as generateConversationId } from "../../src/lib/id"
import { withTransaction } from "../../src/db"

export interface SeedMessage {
  authorId: string
  content: string
  createdAt: Date
}

export function createCaptureMemoService(ctx: EvalContext): MemoService {
  const host = createThreaMemoryHost({ residency: new WorkspaceAIResidencyPolicy({ pool: ctx.pool }) })
  return createMemoService({
    pool: ctx.pool,
    ai: ctx.ai,
    configResolver: ctx.configResolver,
    messageFormatter: new MessageFormatter(host.actors),
    host,
    decisionsAvailability: new DecisionsAvailability(),
    embeddingService: new EmbeddingService({ ai: ctx.ai }),
    analyticsReporter: new DisabledAnalyticsReporter(),
  })
}

/** Posts messages in order, then backdates them to their `createdAt`. Returns the message ids in input order. */
export async function postMessages(ctx: EvalContext, streamId: string, messages: SeedMessage[]): Promise<string[]> {
  const eventService = new EventService(ctx.pool)
  const ids: string[] = []
  for (const message of messages) {
    const created = await eventService.createMessage({
      workspaceId: ctx.workspaceId,
      streamId,
      authorId: message.authorId,
      authorType: AuthorTypes.USER,
      contentJson: parseMarkdown(message.content),
      contentMarkdown: message.content,
    })
    ids.push(created.id)
  }
  await ctx.pool.query(
    `UPDATE messages SET created_at = v.created_at
     FROM unnest($1::text[], $2::timestamptz[]) AS v(id, created_at)
     WHERE messages.id = v.id`,
    [ids, messages.map((m) => m.createdAt)]
  )
  return ids
}

/** Batches in a row that settle nothing before `drainCapture` stops waiting on a provider. */
const MAX_STALLED_BATCHES = 5

/**
 * Records the messages as one resolved conversation and queues it for capture
 * on its top-level stream, where a thread's conversations queue too. Batches
 * take the queue oldest first and a batch revises the stream's earlier memos,
 * so queue a stream's conversations in time order.
 */
export async function recordConversation(
  ctx: EvalContext,
  streamId: string,
  messageIds: string[],
  participantIds: string[]
): Promise<string> {
  const id = generateConversationId()
  await ConversationRepository.insert(ctx.pool, {
    id,
    streamId,
    workspaceId: ctx.workspaceId,
    status: ConversationStatuses.RESOLVED,
  })
  await attachAndQueue(ctx, streamId, id, messageIds, participantIds)
  return id
}

/**
 * Posts one step of a live conversation and captures it: the first step opens
 * the conversation `active`, every step attaches its messages, bumps activity
 * and re-queues the conversation as extraction's `conversation:updated` does,
 * then drains the stream's capture queue.
 */
export async function growConversation(
  ctx: EvalContext,
  memoService: MemoService,
  streamId: string,
  conversationId: string | null,
  messages: SeedMessage[]
): Promise<{ conversationId: string; uncaptured: number }> {
  const { pool, workspaceId } = ctx
  let id = conversationId
  let participantIds: string[] = []
  if (id === null) {
    id = generateConversationId()
    await ConversationRepository.insert(pool, { id, streamId, workspaceId, status: ConversationStatuses.ACTIVE })
  } else {
    const existing = await ConversationRepository.findById(pool, workspaceId, id)
    if (!existing) throw new Error(`Conversation ${id} not found`)
    participantIds = existing.participantIds
  }
  const messageIds = await postMessages(ctx, streamId, messages)
  const authors = new Set([...participantIds, ...messages.map((message) => message.authorId)])
  await attachAndQueue(ctx, streamId, id, messageIds, [...authors])
  return { conversationId: id, uncaptured: await drainCapture(ctx, memoService, streamId) }
}

/**
 * Re-queues without `rereadFromStart`, as the accumulator does: a processed
 * item goes back to unprocessed and keeps its fingerprint and read position,
 * so capture asks again only because the content changed.
 */
async function attachAndQueue(
  ctx: EvalContext,
  streamId: string,
  conversationId: string,
  messageIds: string[],
  participantIds: string[]
): Promise<void> {
  const { pool, workspaceId } = ctx
  await withTransaction(pool, async (client) => {
    await ConversationRepository.addPrimaryMessages(client, workspaceId, conversationId, messageIds, participantIds)
    await ConversationRepository.bumpActivityForIds(client, workspaceId, [conversationId])
    await queueMemoConversations(client, workspaceId, streamId, [conversationId])
  })
}

/**
 * Runs capture batches on a top-level stream until its queue is empty. A
 * failed model call (a provider rate limit, mostly) leaves its conversation
 * queued for the next batch, until capture gives up on it after
 * `MEMO_MAX_FAILED_ATTEMPTS`; batches that settle nothing back off. Returns
 * how many conversations capture never got through: still queued when it
 * stopped, or given up on. Either way their memos say nothing about what
 * capture decides.
 */
export async function drainCapture(ctx: EvalContext, memoService: MemoService, streamId: string): Promise<number> {
  const { pool, workspaceId } = ctx
  const count = async (condition: string, params: unknown[] = []) => {
    const { rows } = await pool.query<{ count: string }>(
      `SELECT count(*) FROM memo_pending_items WHERE workspace_id = $1 AND stream_id = $2 AND ${condition}`,
      [workspaceId, streamId, ...params]
    )
    return Number(rows[0]!.count)
  }
  const countQueued = () => count("processed_at IS NULL")
  let queued = await countQueued()
  for (let stalled = 0; queued > 0 && stalled < MAX_STALLED_BATCHES; ) {
    await memoService.processBatch(workspaceId, streamId)
    const remaining = await countQueued()
    stalled = remaining < queued ? 0 : stalled + 1
    if (stalled > 0) await Bun.sleep(stalled * 5_000)
    queued = remaining
  }
  return queued + (await count("processed_at IS NOT NULL AND failed_attempts >= $3", [MEMO_MAX_FAILED_ATTEMPTS]))
}
