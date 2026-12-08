import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { CapturedMemo } from "@threahq/memory"
import { SavedMessagesService } from "../../src/features/saved-messages"
import { SavedSuggestionsService, suggestCapturedActionItems } from "../../src/features/saved-suggestions"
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

  test("two revisions of one item in the same capture follow it to the latest", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const owner = userId()
    const first = actionItem({ owner, title: "Ship the beta", conversation: conversationId() })
    await record(ws, stream, [first])
    await dismiss(ws, owner, first.memoId)

    const second = actionItem({
      owner,
      title: "Ship the beta on Monday",
      conversation: conversationId(),
      replaces: [first.memoId],
    })
    const third = actionItem({
      owner,
      title: "Ship the beta on Tuesday",
      conversation: conversationId(),
      replaces: [second.memoId],
    })
    await record(ws, stream, [second, third])

    expect((await rows(ws)).map((row) => ({ memo: row.memo_id, status: row.status }))).toEqual([
      { memo: third.memoId, status: "dismissed" },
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

  test("a revision whose title the owner already has open in that conversation takes that suggestion and raises nothing", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const conversation = conversationId()
    const ada = userId()
    const bea = userId()
    const first = actionItem({ owner: ada, title: "Ship the beta", conversation })
    const taken = actionItem({ owner: ada, title: "Ship the beta on Monday", conversation })
    const beasFirst = actionItem({ owner: bea, title: "Ship the beta", conversation })
    const beasOther = actionItem({ owner: bea, title: "Ship the beta on Monday", conversation: conversationId() })
    await record(ws, stream, [first, taken, beasFirst, beasOther])

    const adasRevision = actionItem({
      owner: ada,
      title: "Ship the beta on Monday",
      conversation,
      replaces: [first.memoId],
    })
    const beasRevision = actionItem({
      owner: bea,
      title: "Ship the beta on Monday",
      conversation,
      replaces: [beasFirst.memoId],
    })
    await record(ws, stream, [adasRevision, beasRevision])

    expect(new Set((await rows(ws)).map((row) => `${row.memo_id} ${row.title}`))).toEqual(
      new Set([
        `${first.memoId} Ship the beta`,
        `${adasRevision.memoId} Ship the beta on Monday`,
        `${beasRevision.memoId} Ship the beta on Monday`,
        `${beasOther.memoId} Ship the beta on Monday`,
      ])
    )
  })

  test("two revisions with one title replacing two suggestions in one conversation leave one and raise nothing", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const conversation = conversationId()
    const owner = userId()
    const a = actionItem({ owner, title: "Ship the beta", conversation })
    const b = actionItem({ owner, title: "Ship the beta build", conversation })
    await record(ws, stream, [a, b])

    const fromA = actionItem({ owner, title: "Ship the beta on Monday", conversation, replaces: [a.memoId] })
    const fromB = actionItem({ owner, title: "Ship the beta on Monday", conversation, replaces: [b.memoId] })
    await record(ws, stream, [fromA, fromB])

    const titles = (await rows(ws)).map((row) => row.title)
    expect({
      rows: titles.length,
      monday: titles.filter((title) => title === "Ship the beta on Monday").length,
    }).toEqual({ rows: 2, monday: 1 })
  })

  test("two memos splitting one suggestion: one takes it over, the other is new", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const owner = userId()
    const first = actionItem({ owner, title: "Ship the beta and the docs", conversation: conversationId() })
    await record(ws, stream, [first])
    await dismiss(ws, owner, first.memoId)

    const conversation = conversationId()
    const beta = actionItem({ owner, title: "Ship the beta", conversation, replaces: [first.memoId] })
    const docs = actionItem({ owner, title: "Ship the docs", conversation, replaces: [first.memoId] })
    await record(ws, stream, [beta, docs])

    const statuses = (await rows(ws)).map((row) => row.status).sort()
    expect(statuses).toEqual(["dismissed", "suggested"])
  })

  test("an item asked again under its old title takes over the open suggestion, and stays dismissed once dismissed", async () => {
    const ws = workspaceId()
    const stream = streamId()
    const conversation = conversationId()
    const ada = userId()
    const bea = userId()
    const adasFirst = actionItem({ owner: ada, title: "Publish the release notes", conversation })
    const beasFirst = actionItem({ owner: bea, title: "Publish the release notes", conversation })
    await record(ws, stream, [adasFirst, beasFirst])
    await dismiss(ws, bea, beasFirst.memoId)

    const adasAgain = actionItem({ owner: ada, title: "Publish the release notes", conversation })
    const beasAgain = actionItem({ owner: bea, title: "Publish the release notes", conversation })
    await record(ws, stream, [adasAgain, beasAgain])

    expect(
      new Set((await rows(ws)).map((row) => ({ owner: row.user_id, memo: row.memo_id, status: row.status })))
    ).toEqual(
      new Set([
        { owner: ada, memo: adasAgain.memoId, status: "suggested" },
        { owner: bea, memo: beasFirst.memoId, status: "dismissed" },
      ])
    )
  })

  test("another workspace's suggestion for the replaced memo is untouched", async () => {
    const ws = workspaceId()
    const other = workspaceId()
    const stream = streamId()
    const owner = userId()
    const first = actionItem({ owner, title: "Ship the beta", conversation: conversationId() })
    await record(ws, stream, [first])
    await record(other, streamId(), [first])

    await record(ws, stream, [
      actionItem({ owner, title: "Ship the beta on Monday", conversation: conversationId(), replaces: [first.memoId] }),
    ])

    expect((await rows(other)).map((row) => ({ memo: row.memo_id, title: row.title }))).toEqual([
      { memo: first.memoId, title: "Ship the beta" },
    ])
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
})
