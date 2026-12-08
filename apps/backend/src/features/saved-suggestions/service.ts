import type { Pool, PoolClient } from "pg"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { OutboxRepository } from "../../lib/outbox"
import { listUsersWithStreamAccess } from "../streams"
import type { CapturedMemo } from "@threahq/memory"
import {
  KnowledgeTypes,
  SavedSuggestionStatuses,
  type SavedSuggestionView,
  type SavedMessageView,
} from "@threahq/types"
import { SavedSuggestionsRepository, type SavedSuggestion, type MemoSuggestionParams } from "./repository"
import { toSuggestionView } from "./view"

/** Saved-item creation surface needed on accept — the public slice of SavedMessagesService. */
export interface SavedItemCreator {
  createStandalone(params: {
    workspaceId: string
    userId: string
    title: string
    note: string | null
    remindAt: Date | null
  }): Promise<SavedMessageView>
}

export interface SavedSuggestionsServiceConfig {
  pool: Pool
  savedItemCreator: SavedItemCreator
}

/**
 * Suggests each captured action item to its owner, in the memo capture's
 * transaction (INV-7). Pull-only: no timeline event, no activity row, no badge.
 * An owner who can't read the stream gets none: a carried-over owner may have
 * left it since (INV-62).
 */
export async function suggestCapturedActionItems(
  tx: PoolClient,
  params: { workspaceId: string; streamId: string; memos: CapturedMemo[] }
): Promise<void> {
  const { workspaceId, streamId } = params
  // A memo a batch-mate replaced suggests nothing; its replacer takes over the
  // rows it would have moved, so an answer survives two revisions in one batch.
  const captured = new Map(params.memos.map((memo) => [memo.memoId, memo]))
  const replacedInBatch = new Set(params.memos.flatMap((memo) => memo.replacesMemoIds))
  const replacedChain = (memo: CapturedMemo): string[] =>
    memo.replacesMemoIds.flatMap((id) => {
      const replaced = captured.get(id)
      return replaced ? [id, ...replacedChain(replaced)] : [id]
    })
  const ownedActionItems = params.memos.filter(
    (memo): memo is CapturedMemo & { ownerUserId: string } =>
      memo.knowledgeType === KnowledgeTypes.ACTION_ITEM && !!memo.ownerUserId
  )
  const owners = new Set(ownedActionItems.map((memo) => memo.ownerUserId))
  const readers = await listUsersWithStreamAccess(tx, workspaceId, streamId, [...owners])
  const suggestions: MemoSuggestionParams[] = ownedActionItems.flatMap((memo) =>
    readers.has(memo.ownerUserId) && memo.conversationId && !replacedInBatch.has(memo.memoId)
      ? [
          {
            userId: memo.ownerUserId,
            streamId,
            conversationId: memo.conversationId,
            memoId: memo.memoId,
            title: memo.title,
            context: memo.abstract,
            sourceMessageIds: memo.sourceMessageIds,
            dueAt: memo.dueAt,
            replacesMemoIds: replacedChain(memo),
          },
        ]
      : []
  )
  const written = await SavedSuggestionsRepository.upsertFromMemos(tx, workspaceId, suggestions)
  await publishSuggestionUpserts(tx, workspaceId, written)
}

/**
 * Tells each owner whose pending suggestion's action item left active memory,
 * in the retiring transaction (INV-7), so an open Suggested tab drops it.
 */
export async function announceRetiredSuggestions(
  tx: PoolClient,
  params: { workspaceId: string; memoIds: string[] }
): Promise<void> {
  const pending = await SavedSuggestionsRepository.findPendingByMemoIds(tx, params.workspaceId, params.memoIds)
  await publishSuggestionUpserts(tx, params.workspaceId, pending)
}

/** Carries an in-place memo edit onto its owner's pending suggestion, in the edit's transaction (INV-7). */
export async function syncEditedSuggestions(
  tx: PoolClient,
  params: { workspaceId: string; memoIds: string[] }
): Promise<void> {
  const changed = await SavedSuggestionsRepository.syncPendingWithMemos(tx, params.workspaceId, params.memoIds)
  await publishSuggestionUpserts(tx, params.workspaceId, changed)
}

async function publishSuggestionUpserts(tx: PoolClient, workspaceId: string, rows: SavedSuggestion[]): Promise<void> {
  if (rows.length === 0) return
  await OutboxRepository.insertMany(
    tx,
    rows.map((row) => ({
      eventType: "saved_suggestion:upserted" as const,
      payload: { workspaceId, targetUserId: row.userId, suggestion: toSuggestionView(row) },
    }))
  )
}

export class SavedSuggestionsService {
  private pool: Pool
  private savedItemCreator: SavedItemCreator

  constructor(config: SavedSuggestionsServiceConfig) {
    this.pool = config.pool
    this.savedItemCreator = config.savedItemCreator
  }

  async list(params: {
    workspaceId: string
    userId: string
    status: SavedSuggestionView["status"]
    limit?: number
    cursor?: string
  }): Promise<{ suggestions: SavedSuggestionView[]; nextCursor: string | null }> {
    const limit = params.limit ?? 50
    const rows = await SavedSuggestionsRepository.listByUser(this.pool, params.workspaceId, params.userId, {
      status: params.status,
      limit: limit + 1,
      cursor: params.cursor,
    })
    const page = rows.slice(0, limit)
    return {
      suggestions: page.map(toSuggestionView),
      nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
    }
  }

  /**
   * Accept a suggestion: create a standalone saved item (title + context as
   * its note) and mark the suggestion accepted, pinning the new saved id.
   * Idempotent via the `suggested`→`accepted` guard — a double accept finds no
   * suggested row and 404s rather than creating a second item.
   */
  async accept(params: {
    workspaceId: string
    userId: string
    suggestionId: string
  }): Promise<{ suggestion: SavedSuggestionView; saved: SavedMessageView }> {
    const existing = await SavedSuggestionsRepository.findById(
      this.pool,
      params.workspaceId,
      params.userId,
      params.suggestionId
    )
    if (!existing) {
      throw new HttpError("Suggestion not found", { status: 404, code: "SUGGESTION_NOT_FOUND" })
    }
    if (existing.status !== SavedSuggestionStatuses.SUGGESTED) {
      throw new HttpError("Suggestion already resolved", { status: 409, code: "SUGGESTION_NOT_PENDING" })
    }

    // Create the saved item first (its own tx + outbox), then flip the
    // suggestion. The saved item is the durable artifact; if the status flip
    // lost a race the worst case is an orphaned-but-valid saved item, never a
    // suggestion pointing at a item that doesn't exist.
    const saved = await this.savedItemCreator.createStandalone({
      workspaceId: params.workspaceId,
      userId: params.userId,
      title: existing.title,
      note: existing.context,
      remindAt: existing.dueAt,
    })

    const updated = await withTransaction(this.pool, async (client) => {
      const row = await SavedSuggestionsRepository.updateStatus(
        client,
        params.workspaceId,
        params.userId,
        params.suggestionId,
        {
          status: SavedSuggestionStatuses.ACCEPTED,
          expectedStatus: SavedSuggestionStatuses.SUGGESTED,
          savedMessageId: saved.id,
        }
      )
      if (!row) return null
      await OutboxRepository.insert(client, "saved_suggestion:upserted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        suggestion: toSuggestionView(row),
      })
      return row
    })

    if (!updated) {
      // Lost the race against a concurrent accept/dismiss. The saved item is
      // already created and valid; surface a conflict so the client refetches.
      throw new HttpError("Suggestion already resolved", { status: 409, code: "SUGGESTION_NOT_PENDING" })
    }

    return { suggestion: toSuggestionView(updated), saved }
  }

  async dismiss(params: { workspaceId: string; userId: string; suggestionId: string }): Promise<SavedSuggestionView> {
    const updated = await withTransaction(this.pool, async (client) => {
      const row = await SavedSuggestionsRepository.updateStatus(
        client,
        params.workspaceId,
        params.userId,
        params.suggestionId,
        { status: SavedSuggestionStatuses.DISMISSED, expectedStatus: SavedSuggestionStatuses.SUGGESTED }
      )
      if (!row) return null
      await OutboxRepository.insert(client, "saved_suggestion:upserted", {
        workspaceId: params.workspaceId,
        targetUserId: params.userId,
        suggestion: toSuggestionView(row),
      })
      return row
    })
    if (!updated) {
      throw new HttpError("Suggestion not found", { status: 404, code: "SUGGESTION_NOT_FOUND" })
    }
    return toSuggestionView(updated)
  }
}

export type { SavedSuggestion }
