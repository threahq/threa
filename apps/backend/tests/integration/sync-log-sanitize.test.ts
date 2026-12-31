import { MemoRepository } from "@threahq/memory"
import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { StreamTypes, Visibilities, sharedMessageSlotKey } from "@threahq/types"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository, StreamMemberRepository } from "../../src/features/streams"
import { MessageRepository, MessageVersionRepository } from "../../src/features/messaging"
import { sanitizeSyncEntries, type SyncLogEntry } from "../../src/features/sync"
import { userId, workspaceId, streamId, messageId, memoId, messageVersionId } from "../../src/lib/id"

describe("sanitizeSyncEntries", () => {
  let pool: Pool
  let testWorkspaceId: string
  let viewer: string
  let citingChannel: string
  let privatizedSource: string
  let privateMemo: string
  let readableMemo: string
  let privateSharedMsg: string
  let readableSharedMsg: string
  let sequence = 1n

  function entry(eventType: string, payload: unknown): SyncLogEntry {
    return { syncId: sequence++, eventType, payload, createdAt: new Date() } as SyncLogEntry
  }

  const summaryOf = (memo: string, title: string) => ({
    memoId: memo,
    title,
    knowledgeType: "decision",
    memoType: "message",
    tags: [] as string[],
    updatedAt: new Date().toISOString(),
  })

  const staleOkSlot = (msgId: string) => ({
    type: "sharedMessage" as const,
    state: "ok" as const,
    messageId: msgId,
    streamId: "stream_stale",
    authorId: viewer,
    authorType: "user",
    authorName: "Stale",
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "stale snapshot",
    editedAt: null,
    createdAt: new Date(),
    attachments: [],
  })

  async function seedMemo(sourceStreamId: string, title: string): Promise<string> {
    const id = memoId()
    const msgId = messageId()
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: msgId,
        streamId: sourceStreamId,
        sequence: sequence++,
        authorId: viewer,
        authorType: "user",
        ...testMessageContent("source"),
      })
      await MemoRepository.insert(client, {
        id,
        workspaceId: testWorkspaceId,
        memoType: "message",
        sourceMessageId: msgId,
        title,
        abstract: "abstract",
        keyPoints: [],
        sourceMessageIds: [msgId],
        participantIds: [viewer],
        knowledgeType: "decision",
        tags: [],
        status: "active",
      })
    })
    return id
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testWorkspaceId = workspaceId()
    viewer = userId()
    citingChannel = streamId()
    privatizedSource = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Sync Sanitize",
        slug: `sync-sanitize-${testWorkspaceId}`,
        createdBy: viewer,
      })
      viewer = (await addTestMember(client, testWorkspaceId, viewer)).id
      for (const [id, visibility] of [
        [citingChannel, "private"],
        [privatizedSource, "public"],
      ] as const) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: testWorkspaceId,
          type: StreamTypes.CHANNEL,
          visibility: visibility as (typeof Visibilities)[keyof typeof Visibilities],
          slug: `s-${id.slice(-8)}`,
          createdBy: viewer,
        })
      }
      await StreamMemberRepository.insert(client, testWorkspaceId, citingChannel, viewer)
    })

    privateMemo = await seedMemo(privatizedSource, "Was public when logged")
    readableMemo = await seedMemo(citingChannel, "Cited in its own room")

    privateSharedMsg = messageId()
    readableSharedMsg = messageId()
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: privateSharedMsg,
        streamId: privatizedSource,
        sequence: sequence++,
        authorId: viewer,
        authorType: "user",
        ...testMessageContent("shared while public"),
      })
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: readableSharedMsg,
        streamId: citingChannel,
        sequence: sequence++,
        authorId: viewer,
        authorType: "user",
        ...testMessageContent("current source content"),
      })
    })

    await pool.query(`UPDATE streams SET visibility = 'private' WHERE id = $1`, [privatizedSource])
  })

  afterAll(async () => {
    await pool.end()
  })

  test("drops a memo:updated entry whose room may no longer see the memo", async () => {
    const withheld = entry("memo:updated", {
      workspaceId: testWorkspaceId,
      streamId: citingChannel,
      memoId: privateMemo,
      summary: summaryOf(privateMemo, "Was public when logged"),
    })
    const kept = entry("memo:updated", {
      workspaceId: testWorkspaceId,
      streamId: citingChannel,
      memoId: readableMemo,
      summary: summaryOf(readableMemo, "A title the log froze"),
    })

    const out = await sanitizeSyncEntries(pool, {
      workspaceId: testWorkspaceId,
      userId: viewer,
      entries: [withheld, kept],
    })

    expect(out).toHaveLength(1)
    const payload = out[0].payload as { summary: { memoId: string; title: string } }
    expect(payload.summary.memoId).toBe(readableMemo)
    expect(payload.summary.title).toBe("Cited in its own room")
  })

  test("empties everything a deleted message said, wherever the log carries it", async () => {
    const deleted = messageId()
    const kept = messageId()
    const deletedSequence = sequence++
    await withTransaction(pool, async (client) => {
      for (const [id, position] of [
        [deleted, deletedSequence],
        [kept, sequence++],
      ] as const) {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id,
          streamId: citingChannel,
          sequence: position,
          authorId: viewer,
          authorType: "user",
          ...testMessageContent("stored"),
        })
      }
      await MessageRepository.softDelete(client, testWorkspaceId, deleted)
    })
    const scope = { workspaceId: testWorkspaceId, streamId: citingChannel }
    const said = (id: string, text: string) => ({ messageId: id, contentMarkdown: text, revision: 1 })
    const movedRow = {
      eventType: "messages:moved",
      payload: {
        messages: [
          { id: deleted, contentMarkdown: "gone-moved" },
          { id: kept, contentMarkdown: "kept-moved" },
        ],
      },
    }
    const activity = (id: string, text: string) => ({ messageId: id, context: { contentPreview: text } })
    const summary = (id: string, text: string) => ({ latestReply: { messageId: id, contentMarkdown: text } })
    const preview = (position: bigint, text: string) => ({
      ...scope,
      sequence: position.toString(),
      lastMessagePreview: { authorId: "author_logged", authorType: "user", content: text, createdAt: "2026-01-02" },
    })

    const out = await sanitizeSyncEntries(pool, {
      workspaceId: testWorkspaceId,
      userId: viewer,
      entries: [
        entry("message:created", {
          ...scope,
          event: { eventType: "message_created", payload: said(deleted, "gone-created") },
        }),
        entry("message:edited", {
          ...scope,
          event: { eventType: "message_edited", payload: said(deleted, "gone-edited") },
        }),
        entry("message:created", {
          ...scope,
          event: { eventType: "message_created", payload: said(kept, "kept-created") },
        }),
        entry("messages:moved", {
          ...scope,
          events: [{ eventType: "message_created", payload: said(deleted, "gone-carried") }, structuredClone(movedRow)],
          sourceTombstoneEvent: structuredClone(movedRow),
        }),
        entry("agent_session:started", {
          ...scope,
          event: {
            eventType: "agent_session:started",
            payload: {
              rerunContext: {
                editedMessageId: deleted,
                editedMessageBefore: "gone-old",
                editedMessageAfter: "gone-new",
              },
            },
          },
        }),
        entry("activity:created", { workspaceId: testWorkspaceId, activity: activity(deleted, "gone-mention") }),
        entry("activity:created", { workspaceId: testWorkspaceId, activity: activity(kept, "kept-mention") }),
        entry("stream:activity", preview(deletedSequence, "gone-preview")),
        entry("stream:activity", preview(987_654_321n, "gone-moved-away")),
        entry("thread:updated", { ...scope, threadSummary: summary(deleted, "gone-reply") }),
        entry("thread:updated", { ...scope, threadSummary: summary(kept, "kept-reply") }),
        entry("messages:moved", { ...scope, parentThreadSummary: summary(deleted, "gone-parent-reply") }),
        entry("saved:upserted", { saved: { messageId: deleted, message: { contentMarkdown: "gone-saved" } } }),
        entry("saved:upserted", { saved: { messageId: kept, message: { contentMarkdown: "kept-saved" } } }),
        entry("saved_reminder:fired", { saved: { messageId: deleted, message: { contentMarkdown: "gone-reminder" } } }),
        entry("link_preview:ready", { ...scope, messageId: deleted, previews: [{ title: "gone-link" }] }),
        entry("link_preview:ready", { ...scope, messageId: kept, previews: [{ title: "kept-link" }] }),
        entry("stream:activity", preview(deletedSequence + 1n, "kept-preview")),
        entry("stream:activity", { ...preview(987_654_322n, "gone-emptied"), streamId: streamId() }),
      ],
    })

    const words = JSON.stringify(out.map((e) => e.payload)).match(/(gone|kept)-\w+/g)
    expect(words).toEqual([
      "kept-created",
      "kept-moved",
      "kept-moved",
      "kept-mention",
      "kept-reply",
      "kept-saved",
      "kept-link",
      "kept-preview",
    ])
    const sidebarPreviews = out
      .filter((e) => e.eventType === "stream:activity")
      .map((e) => (e.payload as { lastMessagePreview: unknown }).lastMessagePreview)
    const latestLive = { authorId: viewer, authorType: "user", content: "stored", createdAt: "2026-01-02" }
    expect(sidebarPreviews).toEqual([
      latestLive,
      latestLive,
      { ...latestLive, authorId: "author_logged", content: "kept-preview" },
      { ...latestLive, authorId: "author_logged", content: "" },
    ])
  })

  test("empties stale memoEmbeds inside a replayed message_created payload", async () => {
    const e = entry("message:created", {
      workspaceId: testWorkspaceId,
      streamId: citingChannel,
      event: {
        id: "evt_1",
        eventType: "message_created",
        payload: { messageId: messageId(), memoEmbeds: [summaryOf(privateMemo, "Was public when logged")] },
      },
    })

    const out = await sanitizeSyncEntries(pool, { workspaceId: testWorkspaceId, userId: viewer, entries: [e] })

    const eventPayload = (out[0].payload as { event: { payload: { memoEmbeds: unknown[] } } }).event.payload
    expect(eventPayload.memoEmbeds).toEqual([])
  })

  test("re-hydrates slots per viewer: withheld sources turn private, readable ones refresh", async () => {
    const e = entry("message:created", {
      workspaceId: testWorkspaceId,
      streamId: citingChannel,
      event: { id: "evt_2", eventType: "message_created", payload: { messageId: messageId() } },
      slots: {
        [sharedMessageSlotKey(privateSharedMsg)]: staleOkSlot(privateSharedMsg),
        [sharedMessageSlotKey(readableSharedMsg)]: staleOkSlot(readableSharedMsg),
      },
    })

    const out = await sanitizeSyncEntries(pool, { workspaceId: testWorkspaceId, userId: viewer, entries: [e] })

    const slots = (out[0].payload as { slots: Record<string, { state: string; contentMarkdown?: string }> }).slots
    expect(slots[sharedMessageSlotKey(privateSharedMsg)].state).toBe("private")
    expect(slots[sharedMessageSlotKey(readableSharedMsg)]).toMatchObject({
      state: "ok",
      contentMarkdown: "current source content",
    })
  })

  test("re-hydrates a pinned slot at its pinned revision, not the source's current body", async () => {
    const pinnedSource = messageId()
    const pinned = testMessageContent("body when it was shared")
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: pinnedSource,
        streamId: citingChannel,
        sequence: sequence++,
        authorId: viewer,
        authorType: "user",
        ...testMessageContent("body as it reads now"),
      })
    })
    await MessageVersionRepository.insert(pool, {
      workspaceId: testWorkspaceId,
      id: messageVersionId(),
      messageId: pinnedSource,
      versionNumber: 1,
      contentJson: pinned.contentJson,
      contentMarkdown: pinned.contentMarkdown,
      editedBy: viewer,
    })
    await pool.query(`UPDATE messages SET revision = 2 WHERE id = $1`, [pinnedSource])

    const pinnedKey = sharedMessageSlotKey(pinnedSource, 1)
    const e = entry("message:created", {
      workspaceId: testWorkspaceId,
      streamId: citingChannel,
      event: { id: "evt_pinned", eventType: "message_created", payload: { messageId: messageId() } },
      slots: { [pinnedKey]: staleOkSlot(pinnedSource) },
    })

    const out = await sanitizeSyncEntries(pool, { workspaceId: testWorkspaceId, userId: viewer, entries: [e] })

    const slots = (out[0].payload as { slots: Record<string, Record<string, unknown>> }).slots
    expect(slots[pinnedKey]).toMatchObject({
      state: "ok",
      contentMarkdown: "body when it was shared",
      version: 1,
      currentRevision: 2,
    })
  })
})
