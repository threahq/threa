import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { db, type CachedEvent } from "@/db"
import { createDraftPanelId } from "@/contexts/panel-context"
import type { BoardViewPost } from "./use-stable-board-view"
import type { MemoEmbedSummary } from "@threahq/types"
import {
  publishOptimisticRailEvent,
  useBoardCardMessages,
  __clearBoardRailRegistry,
  __boardRailRegistrySize,
  type BoardCardMessages,
} from "./use-board-card-messages"
import { seedConversationMessages, resetConversationMessageSnapshots } from "@/stores/conversation-messages-store"

const WS = "ws_1"
const STREAM = "stream_1"

function msgEvent(messageId: string, contentMarkdown: string, seq: number, streamId = STREAM): CachedEvent {
  return {
    id: `evt_${messageId}`,
    workspaceId: WS,
    streamId,
    sequence: String(seq),
    _sequenceNum: seq,
    eventType: "message_created",
    payload: { messageId, contentMarkdown, reactions: {} },
    actorId: "usr_1",
    actorType: "user",
    createdAt: new Date(seq).toISOString(),
    _cachedAt: seq,
  } as CachedEvent
}

function pendingReply(id: string, contentMarkdown: string, streamId = STREAM): CachedEvent {
  return {
    ...msgEvent(id, contentMarkdown, 1700000000000, streamId),
    id,
    payload: { messageId: id, contentMarkdown, reactions: {}, conversationId: "conv_1" },
    _status: "pending",
  } as CachedEvent
}

function projectionMessage(id: string, streamId = STREAM) {
  return {
    id,
    streamId,
    authorId: "usr_1",
    authorType: "user" as const,
    contentMarkdown: `projection ${id}`,
    reactions: {},
    attachments: [],
    linkPreviews: [],
    createdAt: new Date(0).toISOString(),
  }
}

function makePost(opts: {
  messageIds: string[]
  openingId: string | null
  recentMessages?: ReturnType<typeof projectionMessage>[]
  streamIds?: string[]
  totalReplies?: number
}): BoardViewPost {
  const { messageIds, openingId, recentMessages = [], streamIds = [STREAM] } = opts
  return {
    id: "conv_1",
    workspaceId: WS,
    _lastActivityMs: 0,
    _cachedAt: 0,
    streamIds,
    conversation: {
      id: "conv_1",
      streamId: STREAM,
      messageIds,
      lastActivityAt: new Date(0).toISOString(),
    },
    openingMessage: openingId ? projectionMessage(openingId) : null,
    recentMessages,
    totalReplies:
      opts.totalReplies ?? (openingId && messageIds[0] === openingId ? messageIds.length - 1 : messageIds.length),
  } as unknown as BoardViewPost
}

beforeEach(async () => {
  __clearBoardRailRegistry()
  await db.events.clear()
  await db.streams.clear()
  await db.conversationMessages.clear()
  resetConversationMessageSnapshots()
})

describe("useBoardCardMessages", () => {
  it("reads a flat conversation's replies live from db.events when the stream is synced", async () => {
    await db.events.bulkPut([
      msgEvent("m1", "the opening", 1),
      msgEvent("r1", "first reply", 2),
      msgEvent("r2", "second reply", 3),
    ])
    const post = makePost({ messageIds: ["m1", "r1", "r2"], openingId: "m1" })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.source).toBe("events"))
    expect(result.current.openingMessage?.contentMarkdown).toBe("the opening")
    expect(result.current.replies.map((m) => m.id)).toEqual(["r1", "r2"])
    expect(result.current.replies.map((m) => m.contentMarkdown)).toEqual(["first reply", "second reply"])
    expect(result.current.totalReplies).toBe(2)
  })

  it("should render each workspace's own messages when two workspaces' cards read the same stream id", async () => {
    await db.events.bulkPut([
      msgEvent("m1", "ws_1 opening", 1),
      msgEvent("r1", "ws_1 reply", 2),
      { ...msgEvent("m1", "ws_2 opening", 1), workspaceId: "ws_2" },
      { ...msgEvent("r1", "ws_2 reply", 2), workspaceId: "ws_2" },
    ])
    const post = makePost({ messageIds: ["m1", "r1"], openingId: "m1" })
    const otherWorkspacePost = { ...post, workspaceId: "ws_2" }
    const first = renderHook(() => useBoardCardMessages(post))
    const second = renderHook(() => useBoardCardMessages(otherWorkspacePost))

    await waitFor(() => {
      expect(first.result.current.source).toBe("events")
      expect(second.result.current.source).toBe("events")
    })
    const shown = (card: BoardCardMessages) => ({
      opening: card.openingMessage?.contentMarkdown,
      replies: card.replies.map((m) => m.contentMarkdown),
    })
    expect({ ws_1: shown(first.result.current), ws_2: shown(second.result.current) }).toEqual({
      ws_1: { opening: "ws_1 opening", replies: ["ws_1 reply"] },
      ws_2: { opening: "ws_2 opening", replies: ["ws_2 reply"] },
    })
  })

  it("merges a conversation that spans its root + a thread (one root) into one chronological run", async () => {
    const THREAD = "stream_thread2"
    await db.events.bulkPut([msgEvent("m1", "the opening", 1, STREAM), msgEvent("r1", "thread reply", 2, THREAD)])
    const post = makePost({
      messageIds: ["m1", "r1"],
      openingId: "m1",
      streamIds: [STREAM, THREAD],
      recentMessages: [projectionMessage("r1", THREAD)],
    })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.source).toBe("events"))
    expect(result.current).toMatchObject({
      openingMessage: { contentMarkdown: "the opening" },
      replies: [{ id: "r1", contentMarkdown: "thread reply", streamId: THREAD }],
      totalReplies: 1,
    })
  })

  it("surfaces a pending optimistic reply tagged with its conversation, before the id lands in messageIds", async () => {
    await db.events.bulkPut([msgEvent("m1", "the opening", 1), msgEvent("r1", "first reply", 2)])
    await db.events.put({
      id: "temp_x",
      workspaceId: WS,
      streamId: STREAM,
      sequence: "3",
      _sequenceNum: 3,
      eventType: "message_created",
      payload: { messageId: "temp_x", contentMarkdown: "my pending reply", reactions: {}, conversationId: "conv_1" },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(3).toISOString(),
      _cachedAt: 3,
      _status: "pending",
    } as CachedEvent)

    const post = makePost({ messageIds: ["m1", "r1"], openingId: "m1" })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.pendingReplies.map((m) => m.id)).toEqual(["temp_x"]))
    expect(result.current.pendingReplies[0]?.contentMarkdown).toBe("my pending reply")
    expect(result.current.replies.map((m) => m.id)).toEqual(["r1"])
  })

  it("bridges a convert-to-thread reply across the swap (no blink / no '1 more') until the real row renders", async () => {
    await db.events.bulkPut([msgEvent("m1", "the opening", 1, STREAM)])
    const lone = makePost({ messageIds: ["m1"], openingId: "m1", streamIds: [STREAM] })
    const { result, rerender } = renderHook((p: BoardViewPost) => useBoardCardMessages(p, "channel"), {
      initialProps: lone,
    })

    const PANEL = "draft:" + STREAM + ":m1"
    await db.events.put({
      id: "temp_c",
      workspaceId: WS,
      streamId: PANEL,
      sequence: "1700000000001",
      _sequenceNum: 1700000000001,
      eventType: "message_created",
      payload: { messageId: "temp_c", contentMarkdown: "my convert reply", reactions: {}, conversationId: "conv_1" },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(3).toISOString(),
      _cachedAt: 3,
      _status: "pending",
    } as CachedEvent)
    rerender({ ...lone } as BoardViewPost)
    await waitFor(() =>
      expect([...result.current.replies, ...result.current.pendingReplies].map((m) => m.id)).toContain("temp_c")
    )

    await db.events.delete([WS, "temp_c"])
    rerender(makePost({ messageIds: ["m1", "msg_real_c"], openingId: "m1", streamIds: [STREAM] }))
    await waitFor(() => expect(result.current.replies.map((m) => m.contentMarkdown)).toEqual(["my convert reply"]))
    expect(result.current.totalReplies).toBe(1)
  })

  it("falls back to the cached projection when the stream isn't in IDB (cold/offline)", async () => {
    const post = makePost({
      messageIds: ["m1", "r1"],
      openingId: "m1",
      recentMessages: [projectionMessage("r1")],
    })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.replies.length).toBe(1))
    expect(result.current).toMatchObject({
      source: "projection",
      replies: [{ contentMarkdown: "projection r1" }],
      openingMessage: { contentMarkdown: "projection m1" },
    })
  })

  it("does not resurrect stale projection bodies when the conversation's replies are all tombstoned in the rail", async () => {
    const del = msgEvent("r1", "stale body", 2)
    ;(del.payload as { deletedAt?: string }).deletedAt = new Date().toISOString()
    await db.events.bulkPut([msgEvent("m1", "opening", 1), del])
    const post = makePost({ messageIds: ["m1", "r1"], openingId: "m1", recentMessages: [projectionMessage("r1")] })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.source).toBe("events"))
    expect(result.current.replies.map((m) => ({ id: m.id, content: m.contentMarkdown }))).toEqual([
      { id: "r1", content: "" },
    ])
    expect(result.current.openingMessage?.contentMarkdown).toBe("opening")
  })

  it("trusts the server reply count when a flat conversation's opening was deleted", async () => {
    await db.events.bulkPut([msgEvent("r1", "a reply", 2)])
    const post = makePost({ messageIds: ["m1_deleted", "r1"], openingId: null, totalReplies: 1 })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.source).toBe("events"))
    expect(result.current.totalReplies).toBe(1)
    expect(result.current.replies.map((m) => m.id)).toEqual(["r1"])
  })

  it("exposes a soft-deleted reply on `deletedById` with blank content", async () => {
    const deleted = msgEvent("r1", "gone", 2)
    const deletedAt = new Date().toISOString()
    ;(deleted.payload as { deletedAt?: string }).deletedAt = deletedAt
    await db.events.bulkPut([msgEvent("m1", "opening", 1), deleted, msgEvent("r2", "here", 3)])
    const post = makePost({ messageIds: ["m1", "r1", "r2"], openingId: "m1" })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.deletedById.get("r1")).toBeDefined())
    expect(result.current.deletedById.get("r1")).toMatchObject({
      id: "r1",
      contentMarkdown: "",
      reactions: {},
      deletedAt,
    })
  })
})

describe("useBoardCardMessages stability (no flicker, no hiding)", () => {
  function renderRecorded(initial: BoardViewPost, hostStreamType?: string) {
    const frames: BoardCardMessages[] = []
    const rendered = renderHook(
      (p: BoardViewPost) => {
        const view = useBoardCardMessages(p, hostStreamType)
        frames.push(view)
        return view
      },
      { initialProps: initial }
    )
    return { frames, ...rendered }
  }

  const shownBodies = (v: BoardCardMessages) => [...v.replies, ...v.pendingReplies].map((m) => m.contentMarkdown)

  it("never doubles a reply while its optimistic row and server echo are both visible", async () => {
    const PANEL = createDraftPanelId(STREAM, "m1")
    await db.events.bulkPut([msgEvent("m1", "the opening", 1, STREAM)])
    const lone = makePost({ messageIds: ["m1"], openingId: "m1", streamIds: [STREAM] })
    const { frames, result } = renderRecorded(lone, "channel")
    await waitFor(() => expect(result.current.source).toBe("events"))

    await db.events.put({
      id: "temp_d",
      workspaceId: WS,
      streamId: PANEL,
      sequence: "1700000000003",
      _sequenceNum: 1700000000003,
      eventType: "message_created",
      payload: { messageId: "temp_d", contentMarkdown: "my doubled reply", reactions: {}, conversationId: "conv_1" },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(3).toISOString(),
      _cachedAt: 3,
      _status: "pending",
    } as CachedEvent)
    await waitFor(() => expect(shownBodies(result.current)).toEqual(["my doubled reply"]))
    const from = frames.length

    await db.events.put({
      id: "msg_real_d",
      workspaceId: WS,
      streamId: STREAM,
      sequence: "2",
      _sequenceNum: 2,
      eventType: "message_created",
      payload: {
        messageId: "msg_real_d",
        contentMarkdown: "my doubled reply",
        reactions: {},
        conversationId: "conv_1",
        clientMessageId: "temp_d",
      },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(4).toISOString(),
      _cachedAt: 4,
    } as CachedEvent)
    await waitFor(() =>
      expect([...result.current.replies, ...result.current.pendingReplies].map((m) => m.id)).toEqual(["msg_real_d"])
    )

    await db.events.delete([WS, "temp_d"])
    await waitFor(() =>
      expect([...result.current.replies, ...result.current.pendingReplies].map((m) => m.id)).toEqual(["msg_real_d"])
    )

    for (const frame of frames.slice(from)) {
      expect(frame.source).toBe("events")
      expect(shownBodies(frame)).toEqual(["my doubled reply"])
    }
  })

  it("shows no phantom '1 more' gap when conversation:updated beats the message echo", async () => {
    await db.events.bulkPut([msgEvent("m1", "the opening", 1, STREAM)])
    const lone = makePost({ messageIds: ["m1"], openingId: "m1", streamIds: [STREAM] })
    const { frames, result, rerender } = renderRecorded(lone, "channel")
    await waitFor(() => expect(result.current.source).toBe("events"))

    await db.events.put({
      id: "temp_p",
      workspaceId: WS,
      streamId: STREAM,
      sequence: "1700000000002",
      _sequenceNum: 1700000000002,
      eventType: "message_created",
      payload: { messageId: "temp_p", contentMarkdown: "my racing reply", reactions: {}, conversationId: "conv_1" },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(3).toISOString(),
      _cachedAt: 3,
      _status: "pending",
    } as CachedEvent)
    await waitFor(() => expect(shownBodies(result.current)).toEqual(["my racing reply"]))
    const from = frames.length

    rerender(makePost({ messageIds: ["m1", "msg_real_p"], openingId: "m1", streamIds: [STREAM] }))
    await waitFor(() => expect(shownBodies(result.current)).toEqual(["my racing reply"]))

    await db.transaction("rw", db.events, async () => {
      await db.events.put({
        id: "msg_real_p",
        workspaceId: WS,
        streamId: STREAM,
        sequence: "2",
        _sequenceNum: 2,
        eventType: "message_created",
        payload: {
          messageId: "msg_real_p",
          contentMarkdown: "my racing reply",
          reactions: {},
          conversationId: "conv_1",
        },
        actorId: "usr_1",
        actorType: "user",
        createdAt: new Date(4).toISOString(),
        _cachedAt: 4,
      } as CachedEvent)
      await db.events.delete([WS, "temp_p"])
    })
    await waitFor(() => expect(result.current.replies.map((m) => m.id)).toEqual(["msg_real_p"]))

    for (const frame of frames.slice(from)) {
      expect(shownBodies(frame)).toEqual(["my racing reply"])
      expect(Math.max(0, frame.totalReplies - frame.replies.length)).toBe(0)
    }
  })

  it("tears a drained rail down once the grace elapses (no subscription leak)", async () => {
    await db.events.bulkPut([msgEvent("m1", "the opening", 1)])
    const post = makePost({ messageIds: ["m1"], openingId: "m1" })
    const { result, unmount } = renderHook(() => useBoardCardMessages(post))
    await waitFor(() => expect(result.current.source).toBe("events"))
    expect(__boardRailRegistrySize()).toBeGreaterThan(0)

    vi.useFakeTimers()
    try {
      unmount()
      expect(__boardRailRegistrySize()).toBeGreaterThan(0)
      vi.advanceTimersByTime(60_000)
      expect(__boardRailRegistrySize()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("shows a published row before its write lands, then hands over to the persisted copy", async () => {
    await db.events.bulkPut([msgEvent("m1", "the opening", 1), msgEvent("r1", "first reply", 2)])
    const post = makePost({ messageIds: ["m1", "r1"], openingId: "m1" })
    const { result } = renderHook(() => useBoardCardMessages(post))
    await waitFor(() => expect(result.current.source).toBe("events"))

    act(() => publishOptimisticRailEvent(pendingReply("temp_x", "my pending reply")))
    expect(result.current.pendingReplies.map((m) => m.id)).toEqual(["temp_x"])
    expect(result.current.pendingReplies[0]?.contentMarkdown).toBe("my pending reply")

    await db.events.put(pendingReply("temp_x", "the persisted copy"))
    await waitFor(() => expect(result.current.pendingReplies[0]?.contentMarkdown).toBe("the persisted copy"))
    expect(result.current.pendingReplies.map((m) => m.id)).toEqual(["temp_x"])
    expect(result.current.replies.map((m) => m.id)).toEqual(["r1"])
  })
})

describe("useBoardCardMessages — backfill-store merge precedence", () => {
  function backfillMessage(id: string, contentMarkdown: string) {
    return {
      id,
      streamId: STREAM,
      authorId: "usr_1",
      authorType: "user" as const,
      contentMarkdown,
      reactions: {},
      attachments: [],
      linkPreviews: [],
      createdAt: new Date(2).toISOString(),
      editedAt: null,
    }
  }

  it("renders the rail's copy for a message present in rail AND backfill AND projection", async () => {
    await db.events.bulkPut([msgEvent("m1", "the opening", 1), msgEvent("r1", "rail body", 2)])
    await seedConversationMessages(WS, "conv_1", [
      backfillMessage("r1", "backfill body"),
      backfillMessage("r2", "backfill r2"),
    ])
    const post = makePost({
      messageIds: ["m1", "r1", "r2"],
      openingId: "m1",
      recentMessages: [projectionMessage("r1")],
    })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.replies).toHaveLength(2))
    expect(result.current.source).toBe("events")
    expect(result.current.replies.map((m) => ({ id: m.id, contentMarkdown: m.contentMarkdown }))).toEqual([
      { id: "r1", contentMarkdown: "rail body" },
      { id: "r2", contentMarkdown: "backfill r2" },
    ])
  })

  it("should keep memo embeds when a reply renders from the backfill store", async () => {
    const memoEmbeds = [{ memoId: "memo_1" }] as unknown as MemoEmbedSummary[]
    await db.events.bulkPut([msgEvent("m1", "the opening", 1)])
    await seedConversationMessages(WS, "conv_1", [{ ...backfillMessage("r2", "backfill r2"), memoEmbeds }])
    const post = makePost({ messageIds: ["m1", "r2"], openingId: "m1", recentMessages: [] })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.replies).toHaveLength(1))
    expect(result.current.replies[0]?.memoEmbeds).toEqual(memoEmbeds)
  })
})
