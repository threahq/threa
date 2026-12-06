import type { Pool, PoolClient } from "pg"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { OutboxRepository } from "../../lib/outbox"
import { MemoRepository, type CapturedMemo } from "@threahq/memory"
import {
  KnowledgeTypes,
  MemoStatuses,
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

/**
 * Pages one list request reads while hidden pending rows (their action item
 * retired) leave it short. Bounded so a user with a long run of retired items
 * can't turn one request into an unbounded scan; past it the response comes
 * back short and its cursor resumes where the reading stopped.
 */
const LIST_MAX_PAGES = 5

export interface SavedSuggestionsServiceConfig {
  pool: Pool
  savedItemCreator: SavedItemCreator
}

/**
 * Suggests each captured action item to its owner, in the memo capture's
 * transaction (INV-7). Pull-only: no timeline event, no activity row, no badge.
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
  const suggestions: MemoSuggestionParams[] = params.memos.flatMap((memo) =>
    memo.knowledgeType === KnowledgeTypes.ACTION_ITEM &&
    memo.ownerUserId &&
    memo.conversationId &&
    !replacedInBatch.has(memo.memoId)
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
  await OutboxRepository.insertMany(
    tx,
    written.map((row) => ({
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
    const shown: SavedSuggestion[] = []
    let cursor = params.cursor
    for (let pages = 0; pages < LIST_MAX_PAGES; pages++) {
      const rows = await SavedSuggestionsRepository.listByUser(this.pool, params.workspaceId, params.userId, {
        status: params.status,
        limit: limit + 1,
        cursor,
      })
      const page = rows.slice(0, limit)
      const visible =
        params.status === SavedSuggestionStatuses.SUGGESTED ? await this.withOpenMemos(params.workspaceId, page) : page
      const visibleIds = new Set(visible.map((row) => row.id))
      for (const [index, row] of page.entries()) {
        if (visibleIds.has(row.id)) shown.push(row)
        if (shown.length === limit) {
          const more = index < page.length - 1 || rows.length > limit
          return { suggestions: shown.map(toSuggestionView), nextCursor: more ? row.id : null }
        }
      }
      if (rows.length <= limit) return { suggestions: shown.map(toSuggestionView), nextCursor: null }
      cursor = page[page.length - 1]!.id
    }
    return { suggestions: shown.map(toSuggestionView), nextCursor: cursor ?? null }
  }

  /** Drops pending rows whose action item is no longer open. */
  private async withOpenMemos(workspaceId: string, rows: SavedSuggestion[]): Promise<SavedSuggestion[]> {
    const memoIds = rows.flatMap((row) => (row.memoId ? [row.memoId] : []))
    if (memoIds.length === 0) return rows
    const memos = await MemoRepository.findByIdsInWorkspace(this.pool, workspaceId, memoIds)
    return rows.filter((row) => !row.memoId || memos.get(row.memoId)?.status === MemoStatuses.ACTIVE)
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
