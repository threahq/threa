import { AuthorTypes } from "@threahq/types"
import { chunkIds, composeSql, logger, registerBackfill, type BackfillContext } from "@threahq/backend-common"
import { RecordMessageRepository, type RecordMessage } from "@threahq/record"
import type { StreamGate } from "../host"
import type { EmbeddingServiceLike } from "../memos/embedding-service"
import { hashEmbeddingText } from "../memos/embedding-write-guard"
import { loadMessageEmbeddingText } from "./embedding-text"
import { MessageIndexRepository } from "./repository"

/** The embeddings API caps tokens per request, and a chunk can hold up to 500 messages of up to 8k chars each. */
const EMBED_SUB_BATCH_SIZE = 100

export type MessageEmbeddingChunk = { ids: string[] }

/**
 * Same eligibility the live path applies (`MessageEmbeddingHandler` + `createMessageEmbeddingWorker`):
 * non-system, non-deleted, non-sealed, at least 10 chars of content. Shared via
 * `composeSql` fragment nesting between `plan` and `processChunk`'s process-time
 * recheck (INV-20) so the two can't drift.
 */
function eligiblePredicate(streams: StreamGate, workspaceId: string) {
  return composeSql`
  NOT ${streams.sealedStreamSql(workspaceId, "m.stream_id")}
  AND m.deleted_at IS NULL
  AND m.author_type <> ${AuthorTypes.SYSTEM}
  AND length(btrim(m.content_markdown)) >= 10
`
}

export async function plan(
  ctx: BackfillContext & { streams: StreamGate },
  workspaceId: string
): Promise<MessageEmbeddingChunk[]> {
  const result = await ctx.pool.query<{ id: string }>(composeSql`
    SELECT m.id
    FROM messages m
    WHERE m.workspace_id = ${workspaceId}
      AND ${eligiblePredicate(ctx.streams, workspaceId)}
    ORDER BY m.id
  `)
  return chunkIds(result.rows.map((row) => row.id)).map((ids) => ({ ids }))
}

export interface MessageEmbeddingBackfillContext extends BackfillContext {
  embeddingService: EmbeddingServiceLike
  streams: StreamGate
}

export async function processChunk(
  ctx: MessageEmbeddingBackfillContext,
  workspaceId: string,
  chunk: MessageEmbeddingChunk
): Promise<{ processed: number }> {
  if (chunk.ids.length === 0) return { processed: 0 }

  const byId = await RecordMessageRepository.findByIds(ctx.pool, workspaceId, chunk.ids)

  // Recheck the eligibility predicate at process time, workspace-scoped (INV-8): a
  // message that lost eligibility since `plan` (deleted, its stream sealed)
  // is dropped instead of being embedded on a stale assumption.
  const eligible = await ctx.pool.query<{ id: string }>(composeSql`
    SELECT m.id
    FROM messages m
    WHERE m.workspace_id = ${workspaceId}
      AND m.id = ANY(${chunk.ids}::text[])
      AND ${eligiblePredicate(ctx.streams, workspaceId)}
  `)
  const eligibleIds = new Set(eligible.rows.map((row) => row.id))
  const messages = chunk.ids
    .map((id) => byId.get(id))
    .filter((message): message is RecordMessage => message !== undefined && eligibleIds.has(message.id))

  const storedHashes = await MessageIndexRepository.findEmbeddingSourceHashes(ctx.pool, workspaceId, chunk.ids)
  const withText: Array<{
    message: RecordMessage
    text: string
    sourceHash: string
    expectedSourceHash: string | null
  }> = []
  for (const message of messages) {
    const text = await loadMessageEmbeddingText(ctx.pool, workspaceId, message)
    if (text === null) {
      logger.warn(
        { messageId: message.id, streamId: message.streamId },
        "message-embedding-backfill: stream not found, skipping"
      )
      continue
    }
    const sourceHash = hashEmbeddingText(text)
    const expectedSourceHash = storedHashes.get(message.id) ?? null
    if (expectedSourceHash === sourceHash) continue
    withText.push({ message, text, sourceHash, expectedSourceHash })
  }

  let processed = 0
  for (let i = 0; i < withText.length; i += EMBED_SUB_BATCH_SIZE) {
    const sub = withText.slice(i, i + EMBED_SUB_BATCH_SIZE)
    const embeddings = await ctx.embeddingService.embedBatch(
      sub.map((entry) => entry.text),
      { workspaceId, functionId: "message-embedding-backfill" }
    )
    processed += await MessageIndexRepository.updateEmbeddings(
      ctx.pool,
      workspaceId,
      sub.map((entry, index) => ({
        id: entry.message.id,
        embedding: embeddings[index]!,
        sourceHash: entry.sourceHash,
        expectedSourceHash: entry.expectedSourceHash,
        observedContent: entry.message.contentMarkdown,
      }))
    )
  }

  return { processed }
}

export function registerMessageEmbeddingBackfill(deps: {
  embeddingService: EmbeddingServiceLike
  streams: StreamGate
}): void {
  registerBackfill<MessageEmbeddingChunk>({
    name: "message-embeddings-context",
    plan: (ctx, workspaceId) => plan({ ...ctx, streams: deps.streams }, workspaceId),
    processChunk: (ctx, workspaceId, chunk) =>
      processChunk({ ...ctx, embeddingService: deps.embeddingService, streams: deps.streams }, workspaceId, chunk),
  })
}
