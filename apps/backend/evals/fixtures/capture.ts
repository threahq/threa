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

const MAX_STALLED_BATCHES = 5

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
