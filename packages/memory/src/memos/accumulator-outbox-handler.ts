import type { Pool, PoolClient } from "pg"
import { findMemoryModeStream, isMemoryAutomationOn } from "@threahq/record"
import { ConversationRepository } from "../conversations/repository"
import type { StreamGate } from "../host"
import { MemoStreamStateRepository as StreamStateRepository } from "./stream-state-repository"
import { PendingItemRepository } from "./pending-item-repository"
import { MemoRepository } from "./repository"
import { publishSharedMemoChanges } from "./shared-changes"
import { pendingItemId } from "@threahq/backend-common"
import { logger } from "@threahq/backend-common"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig, type OutboxEvent } from "@threahq/backend-common"
import { withClient, withTransaction } from "@threahq/backend-common"

export type MemoAccumulatorHandlerConfig = DebouncedOutboxHandlerConfig

/**
 * Queues conversations for batch memo processing, which the batch worker drains
 * on per-stream debouncing: at most every 5 minutes per stream, or after 30s quiet.
 *
 * message:created events are NOT handled here. Boundary extraction
 * creates/updates conversations on every message, and the conversation events
 * trigger memo processing via the conversation path only.
 */
export class MemoAccumulatorHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly streams: StreamGate

  constructor(db: Pool, streams: StreamGate, config?: MemoAccumulatorHandlerConfig) {
    super(db, { listenerId: "memo-accumulator", ...config })
    this.streams = streams
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    switch (event.eventType) {
      case "conversation:created":
      case "conversation:updated":
        await this.handleConversationEvent(event)
        break
      case "message:edited":
      case "message:deleted":
        await this.handleMessageMutation(event)
        break
    }
  }

  private async handleConversationEvent(outboxEvent: { id: bigint; payload: unknown }): Promise<void> {
    const payload = outboxEvent.payload as unknown as Record<string, unknown>

    if (
      typeof payload.streamId !== "string" ||
      typeof payload.workspaceId !== "string" ||
      typeof payload.conversationId !== "string"
    ) {
      return
    }

    // Staleness-sweep fades carry no new content: re-queueing here would re-run
    // memo extraction over an idle (possibly months-old) conversation.
    if (payload.origin === "staleness-sweep") {
      return
    }

    const { streamId, workspaceId, conversationId } = payload as {
      streamId: string
      workspaceId: string
      conversationId: string
    }

    // E2E streams: boundary extraction never creates conversations for E2E
    // streams, so this is defense-in-depth — a conversation event whose
    // stream became E2E should still not trigger memo processing.
    if (await this.streams.isSealed(this.db, workspaceId, streamId)) {
      return
    }
    if (await this.streams.isMirror(this.db, workspaceId, streamId)) return

    await withClient(this.db, (client) => queueMemoConversations(client, workspaceId, streamId, [conversationId]))
  }

  /**
   * An edit or delete changes what memos drawn from the message may say, so its
   * conversations go back through the batch. A delete also retires the memos
   * citing it straight away, whatever the stream's memory mode: archived when
   * none of their sources survive, otherwise superseded. A conversation memo is
   * re-extracted from the rest by the requeued batch, which reads the whole
   * conversation again since the surviving sources may sit in any earlier
   * pass; a saved or reflective memo has no conversation to re-extract from,
   * so it is gone.
   */
  private async handleMessageMutation(event: OutboxEvent): Promise<void> {
    const payload = event.payload as unknown as Record<string, unknown>
    const messageId =
      event.eventType === "message:deleted"
        ? payload.messageId
        : (payload.event as { payload?: { messageId?: unknown } } | undefined)?.payload?.messageId
    if (
      typeof payload.workspaceId !== "string" ||
      typeof payload.streamId !== "string" ||
      typeof messageId !== "string"
    ) {
      return
    }
    const { workspaceId, streamId } = payload as { workspaceId: string; streamId: string }

    if (await this.streams.isSealed(this.db, workspaceId, streamId)) {
      return
    }
    // A shared copy mirrors another workspace's channel; its automation runs there.
    if (await this.streams.isMirror(this.db, workspaceId, streamId)) return

    await withTransaction(this.db, async (client) => {
      // A retirement queues the conversations itself, to be read from the start.
      if (
        event.eventType === "message:deleted" &&
        (await retireMemosCitingDeletedMessage(client, workspaceId, streamId, messageId)) > 0
      ) {
        return
      }
      const conversations = await ConversationRepository.findByMessageId(client, workspaceId, messageId)
      await queueMemoConversations(
        client,
        workspaceId,
        streamId,
        conversations.map((c) => c.id)
      )
    })
  }
}

/**
 * Archives the active memos citing a deleted message when none of their
 * sources survive and supersedes the rest. The message's conversations and
 * the one each memo was written from are queued to be read again from the
 * start. Returns how many memos it retired; with none, it queues nothing.
 */
export async function retireMemosCitingDeletedMessage(
  client: PoolClient,
  workspaceId: string,
  streamId: string,
  messageId: string
): Promise<number> {
  // Held by every memo save in the stream: a memo saved concurrently
  // either commits before the lookup below, or sees the deletion.
  const memoStream = await findMemoryModeStream(client, workspaceId, streamId)
  if (memoStream) await MemoRepository.lockStreamSaves(client, memoStream.id)

  const citing = await MemoRepository.findActiveCitingMessage(client, workspaceId, messageId)
  if (citing.length === 0) return 0

  // A memo keeps the sources of the memos it retired, so it can be written
  // from a conversation the deleted message was never part of, in a stream
  // this save lock does not cover. Queued before the memo rows change: a
  // batch save takes its stream's state row before its memo rows.
  const conversations = new Map(
    [
      ...(await ConversationRepository.findByMessageId(client, workspaceId, messageId)),
      ...(await ConversationRepository.findByIds(
        client,
        workspaceId,
        citing.flatMap((c) => c.memo.sourceConversationId ?? [])
      )),
    ].map((c) => [c.id, c])
  )
  for (const conversationStreamId of new Set([...conversations.values()].map((c) => c.streamId))) {
    await queueMemoConversations(
      client,
      workspaceId,
      conversationStreamId,
      [...conversations.values()].filter((c) => c.streamId === conversationStreamId).map((c) => c.id),
      { rereadFromStart: true }
    )
  }

  await MemoRepository.archiveMany(
    client,
    workspaceId,
    citing.filter((c) => !c.hasLiveSource).map((c) => c.memo.id)
  )
  await MemoRepository.markSuperseded(
    client,
    workspaceId,
    citing.filter((c) => c.hasLiveSource).map((c) => c.memo.id),
    "A source message was deleted",
    null
  )
  await publishSharedMemoChanges(
    client,
    citing.map((c) => c.memo)
  )
  return citing.length
}

export async function queueMemoConversations(
  client: PoolClient,
  workspaceId: string,
  streamId: string,
  conversationIds: string[],
  options: { rereadFromStart?: boolean } = {}
): Promise<void> {
  if (conversationIds.length === 0) return

  // `off` excludes the stream from memo extraction *and* passive to-do
  // capture (both ride processBatch, which never runs without queued items).
  const topLevelStream = await findMemoryModeStream(client, workspaceId, streamId)
  if (!topLevelStream) {
    // Nothing to attribute memos to, so don't queue an orphan.
    logger.warn({ workspaceId, streamId }, "Stream not found for memo accumulator")
    return
  }
  if (!isMemoryAutomationOn(topLevelStream)) {
    logger.debug({ workspaceId, streamId }, "Memory automation off for stream — skipping memo queue")
    return
  }

  // Stream state before pending rows, the order a batch save locks them in.
  await StreamStateRepository.upsertActivity(client, workspaceId, topLevelStream.id)

  await PendingItemRepository.queue(
    client,
    conversationIds.map((itemId) => ({
      id: pendingItemId(),
      workspaceId,
      streamId: topLevelStream.id,
      itemType: "conversation",
      itemId,
    })),
    options
  )

  logger.debug(
    { workspaceId, streamId: topLevelStream.id, conversationIds },
    "Conversations queued for memo processing"
  )
}
