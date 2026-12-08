import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { CapturedMemo } from "@threahq/memory"
import { SavedMessagesService } from "../../src/features/saved-messages"
import {
  SavedSuggestionsService,
  suggestCapturedActionItems,
  syncEditedSuggestions,
} from "../../src/features/saved-suggestions"
import { conversationId, memoId, messageId, streamId, userId, workspaceId } from "../../src/lib/id"
import { setupTestDatabase, withTransaction } from "./setup"

interface Row {
  memo_id: string
  user_id: string
  status: string
  title: string
  stream_id: string
  conversation_id: string
}

describe("suggestions written from captured action items", () => {
  let pool: Pool
  let service: SavedSuggestionsService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    service = new SavedSuggestionsService({ pool, savedItemCreator: new SavedMessagesService({ pool }) })
  })

  afterAll(async () => {
    await pool.end()
  })

  function actionItem(params: {
    owner: string
    title: string
    conversation: string
    replaces?: string[]
    memo?: string
  }): CapturedMemo {
    return {
      memoId: params.memo ?? memoId(),
      title: params.title,
      abstract: `${params.title}.`,
      knowledgeType: "action_item",
      sourceMessageIds: [messageId()],
      conversationId: params.conversation,
      ownerUserId: params.owner,
      dueAt: null,
      replacesMemoIds: params.replaces ?? [],
    }
  }

  /** Each owner as a user and a member of `stream`, a private channel, so they can read it. */
  async function seedReaders(ws: string, stream: string, owners: string[]): Promise<void> {
    await pool.query(
      `INSERT INTO users (id, workspace_id, workos_user_id, email, role, slug, name)
       SELECT owner, $1, owner, owner || '@test.local', 'member', 'test-' || owner, 'Test'
       FROM unnest($2::text[]) AS owner
       ON CONFLICT DO NOTHING`,
      [ws, owners]
    )
    await pool.query(
      `INSERT INTO streams (id, workspace_id, type, visibility, created_by)
       VALUES ($1, $2, 'channel', 'private', $3)
       ON CONFLICT DO NOTHING`,
      [stream, ws, owners[0]]
    )
    await pool.query(
      `INSERT INTO stream_members (workspace_id, stream_id, member_id)
       SELECT $1, $2, owner FROM unnest($3::text[]) AS owner
       ON CONFLICT DO NOTHING`,
      [ws, stream, owners]
    )
  }

  async function record(ws: string, stream: string, memos: CapturedMemo[]): Promise<void> {
    await seedReaders(
      ws,
      stream,
      memos.flatMap((memo) => (memo.ownerUserId ? [memo.ownerUserId] : []))
    )
    await withTransaction(pool, (client) =>
      suggestCapturedActionItems(client, { workspaceId: ws, streamId: stream, memos })
    )
  }

  async function rows(ws: string): Promise<Row[]> {
    const result = await pool.query<Row>(
      `SELECT memo_id, user_id, status, title, stream_id, conversation_id
       FROM saved_suggestions WHERE workspace_id = $1 ORDER BY id`,
      [ws]
    )
    return result.rows
  }

  async function dismiss(ws: string, owner: string, memo: string): Promise<void> {
    const { rows: found } = await pool.query<{ id: string }>(
      "SELECT id FROM saved_suggestions WHERE workspace_id = $1 AND user_id = $2 AND memo_id = $3",
      [ws, owner, memo]
    )
    await service.dismiss({ workspaceId: ws, userId: owner, suggestionId: found[0]!.id })
  }

  test("one memo replacing a pending and a dismissed suggestion carries the dismissal", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const conversation = conversationId()
    const owner = userId()
    const pending = actionItem({ owner, title: "Ship the beta", conversation })
    const dismissed = actionItem({ owner, title: "Ship the beta build", conversation })
    await record(ws, stream, [pending])
    // Ids are ULIDs: a later millisecond gives the pending row the smaller id.
    await Bun.sleep(5)
    await record(ws, stream, [dismissed])
    await dismiss(ws, owner, dismissed.memoId)

    const revised = actionItem({
      owner,
      title: "Ship the beta on Monday",
      conversation,
      replaces: [pending.memoId, dismissed.memoId],
    })
    await record(ws, stream, [revised])

    expect((await rows(ws)).map((row) => ({ memo: row.memo_id, status: row.status }))).toEqual([
      { memo: pending.memoId, status: "suggested" },
      { memo: revised.memoId, status: "dismissed" },
    ])
  })

  test("a revision captured in another stream moves the suggestion to where its sources are", async () => {
    const ws = workspaceId()
    const owner = userId()
    const thread = streamId()
    const channel = streamId()
    const first = actionItem({ owner, title: "Ship the beta", conversation: conversationId() })
    await record(ws, thread, [first])

    const revised = actionItem({
      owner,
      title: "Ship the beta on Monday",
      conversation: conversationId(),
      replaces: [first.memoId],
    })
    await record(ws, channel, [revised])

    expect(
      (await rows(ws)).map((row) => ({
        memo: row.memo_id,
        stream: row.stream_id,
        conversation: row.conversation_id,
      }))
    ).toEqual([{ memo: revised.memoId, stream: channel, conversation: revised.conversationId! }])
  })

  test("two captures racing to suggest one title in one conversation both commit, with one row", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const conversation = conversationId()
    const owner = userId()
    await seedReaders(ws, stream, [owner])
    const first = await pool.connect()
    const second = await pool.connect()
    try {
      await first.query("BEGIN")
      await second.query("BEGIN")
      await suggestCapturedActionItems(first, {
        workspaceId: ws,
        streamId: stream,
        memos: [actionItem({ owner, title: "Ship the beta", conversation })],
      })
      const racing = suggestCapturedActionItems(second, {
        workspaceId: ws,
        streamId: stream,
        memos: [actionItem({ owner, title: "Ship the beta", conversation })],
      })
      await first.query("COMMIT")
      await racing
      await second.query("COMMIT")
    } finally {
      first.release()
      second.release()
    }

    expect((await rows(ws)).map((row) => row.title)).toEqual(["Ship the beta"])
  })

  test("should keep a pending row's title, take the new abstract and commit when an edited memo's title collides with another of the owner's rows", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const conversation = conversationId()
    const owner = userId()
    const kept = actionItem({ owner, title: "Ship the beta", conversation })
    const edited = actionItem({ owner, title: "Ship the beta build", conversation })
    await record(ws, stream, [kept, edited])
    await pool.query(
      `INSERT INTO memos (id, workspace_id, memo_type, source_message_id, title, abstract, source_message_ids, participant_ids, knowledge_type)
       VALUES ($1, $2, 'message', $3, 'Ship the beta', 'Ship it Monday.', '{}', '{}', 'action_item')`,
      [edited.memoId, ws, messageId()]
    )

    await withTransaction(pool, (client) =>
      syncEditedSuggestions(client, { workspaceId: ws, memoIds: [edited.memoId] })
    )

    const { rows: synced } = await pool.query<{ memo_id: string; title: string; context: string }>(
      "SELECT memo_id, title, context FROM saved_suggestions WHERE workspace_id = $1 ORDER BY title",
      [ws]
    )
    expect(synced).toEqual([
      { memo_id: kept.memoId, title: "Ship the beta", context: "Ship the beta." },
      { memo_id: edited.memoId, title: "Ship the beta build", context: "Ship it Monday." },
    ])
  })
})
