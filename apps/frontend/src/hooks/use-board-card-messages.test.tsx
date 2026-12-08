import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { db, type CachedEvent } from "@/db"
import { createDraftPanelId } from "@/contexts/panel-context"
import type { BoardViewPost } from "./use-stable-board-view"
import {
  publishOptimisticRailEvent,
  useBoardCardMessages,
  __clearBoardRailRegistry,
  __boardRailRegistrySize,
  type BoardCardMessages,
} from "./use-board-card-messages"
import { seedConversationMessages, __resetConversationMessageSnapshots } from "@/stores/conversation-messages-store"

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

/** An optimistic reply as the send path publishes it: tagged with its target
 *  conversation, pending, and not yet a member of the conversation. */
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
  /** Streams the card reads — defaults to the anchor stream only. */
  streamIds?: string[]
  /** Server-projected reply count; defaults to the flat/thread derivation. */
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
  __resetConversationMessageSnapshots()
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
    await db.events.bulkPut([
      msgEvent("m1", "the opening", 1, STREAM),
      // The reply lives in a thread under the same root — a cross-stream member.
      msgEvent("r1", "thread reply", 2, THREAD),
    ])
    const post = makePost({
      messageIds: ["m1", "r1"],
      openingId: "m1",
      streamIds: [STREAM, THREAD],
      recentMessages: [projectionMessage("r1", THREAD)],
    })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.source).toBe("events"))
    expect(result.current.openingMessage?.contentMarkdown).toBe("the opening")
    // The thread member draws live from its own stream's rail, merged in by time.
    expect(result.current.replies.map((m) => m.id)).toEqual(["r1"])
    expect(result.current.replies[0]?.contentMarkdown).toBe("thread reply")
    expect(result.current.replies[0]?.streamId).toBe(THREAD)
    expect(result.current.totalReplies).toBe(1)
  })

  it("surfaces a pending optimistic reply tagged with its conversation, before the id lands in messageIds", async () => {
    await db.events.bulkPut([msgEvent("m1", "the opening", 1), msgEvent("r1", "first reply", 2)])
    // The viewer's just-sent reply: an optimistic pending event tagged with the
    // target conversation, not yet a member of the conversation's messageIds.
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
    // Optimistic, so it doesn't inflate the rail replies (not yet in messageIds).
    expect(result.current.replies.map((m) => m.id)).toEqual(["r1"])
  })

  it("bridges a convert-to-thread reply across the swap (no blink / no '1 more') until the real row renders", async () => {
    // Lone root post; the opener is synced in the root stream.
    await db.events.bulkPut([msgEvent("m1", "the opening", 1, STREAM)])
    const lone = makePost({ messageIds: ["m1"], openingId: "m1", streamIds: [STREAM] })
    const { result, rerender } = renderHook((p: BoardViewPost) => useBoardCardMessages(p, "channel"), {
      initialProps: lone,
    })

    // 1) Optimistic convert reply: tagged with the conversation, written under the
    //    draft-thread panel (a stream the card watches for a lone threadable post).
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
    // The card must subscribe to the draft panel for a lone channel post.
    rerender({ ...lone } as BoardViewPost)
    await waitFor(() =>
      expect([...result.current.replies, ...result.current.pendingReplies].map((m) => m.id)).toContain("temp_c")
    )

    // 2) The swap deletes the optimistic row (it moved to the real thread stream,
    //    which the card isn't subscribed to yet) AND messageIds now lists the real
    //    id — the gap where it belongs to no rail. The reply must NOT blink out and
    //    must NOT collapse under a "1 more" gap.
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

    // Stays on the projection — there are no events for this stream locally.
    await waitFor(() => expect(result.current.replies.length).toBe(1))
    expect(result.current.source).toBe("projection")
    expect(result.current.replies[0]?.contentMarkdown).toBe("projection r1")
    expect(result.current.openingMessage?.contentMarkdown).toBe("projection m1")
  })

  it("does not resurrect stale projection bodies when the conversation's replies are all tombstoned in the rail", async () => {
    const del = msgEvent("r1", "stale body", 2)
    ;(del.payload as { deletedAt?: string }).deletedAt = new Date().toISOString()
    await db.events.bulkPut([msgEvent("m1", "opening", 1), del])
    // The cached projection still carries the pre-deletion body (a stale snapshot).
    const post = makePost({ messageIds: ["m1", "r1"], openingId: "m1", recentMessages: [projectionMessage("r1")] })
    const { result } = renderHook(() => useBoardCardMessages(post))

    await waitFor(() => expect(result.current.source).toBe("events"))
    // The rail has seen r1 (as a tombstone), so the deleted body is gone, not
    // resurrected from the projection — the row survives, its content does not.
    expect(result.current.replies.map((m) => ({ id: m.id, content: m.contentMarkdown }))).toEqual([
      { id: "r1", content: "" },
    ])
    expect(result.current.openingMessage?.contentMarkdown).toBe("opening")
  })

  it("trusts the server reply count when a flat conversation's opening was deleted", async () => {
    // The opening (messageIds[0]) was deleted, so post.openingMessage is null and
    // openingId is unknown. The server already excluded it (totalReplies = 1); the
    // hook must not recount the missing opening as a reply (which would give 2).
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

// Frame-recording stability suite: every committed render is captured, so a
// transient regression (a projection flash, a reply blinking out for one frame)
// fails the test even though a final `waitFor` would have settled past it.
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
    // The deterministic form of a race the liveQuery rails can produce: the echo
    // swap (put real + delete temp, one transaction) is atomic PER RAIL, but a
    // card merges several independent rails — the draft-panel rail can still be
    // on its pre-swap snapshot (temp row present) when the reply stream's rail
    // already shows the echo. Model that window literally: both rows in IDB at
    // once. The echo's clientMessageId names the temp row, so the card must
    // render the reply exactly once throughout.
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

    // Echo lands on the anchor stream while the temp row still exists.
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

    // The swap's delete finally lands; nothing on screen may move.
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
    // Live-observed order (dev repro): the server's conversation aggregate lands
    // BEFORE the echo swaps the optimistic row, so messageIds lists a real id the
    // rail hasn't seen while the same message is still on screen under its client
    // id. The card must not count that id as a hidden message above the very
    // reply it refers to.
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

    // conversation:updated first: the real id joins messageIds, echo not yet in.
    rerender(makePost({ messageIds: ["m1", "msg_real_p"], openingId: "m1", streamIds: [STREAM] }))
    await waitFor(() => expect(shownBodies(result.current)).toEqual(["my racing reply"]))

    // Echo swap second.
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

    // In every frame: the reply renders exactly once, and nothing reads as hidden
    // (a phantom gap would be totalReplies exceeding the rendered reply rows).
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

    // Fake timers only around the unmount so the teardown setTimeout is
    // controllable; the async rail setup above ran under real timers.
    vi.useFakeTimers()
    try {
      unmount()
      // The grace holds the rail briefly after the last subscriber leaves…
      expect(__boardRailRegistrySize()).toBeGreaterThan(0)
      // …and the deadline actually drains it (the leak half of the contract).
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

    // The send publishes to the rail before it writes to IDB — nothing is in
    // db.events yet, and the reply must already be on the card.
    act(() => publishOptimisticRailEvent(pendingReply("temp_x", "my pending reply")))
    expect(result.current.pendingReplies.map((m) => m.id)).toEqual(["temp_x"])
    expect(result.current.pendingReplies[0]?.contentMarkdown).toBe("my pending reply")

    // The write lands. Distinct content so the wait can only be satisfied by the
    // persisted copy — waiting on the id alone would resolve on the published row
    // and assert nothing about the hand-over.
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
    // r2 is missing from the rail, so the backfill layer is subscribed; r1 is in
    // all three layers and must render the rail's copy.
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
})
