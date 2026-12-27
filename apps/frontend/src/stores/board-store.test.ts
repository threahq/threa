import { describe, it, expect, beforeEach } from "vitest"
import { resetConversationMessageSnapshots } from "@/stores/conversation-messages-store"
import { renderHook, waitFor } from "@testing-library/react"
import Dexie from "dexie"
import { db } from "@/db"
import { ThreaDatabase, getActiveDb, setActiveDb } from "@/db/database"
import {
  seedBoardPosts,
  mergeBoardConversation,
  putOptimisticBoardPost,
  reconcileOptimisticBoardPost,
  deleteOptimisticBoardPost,
  setBoardRootArchived,
  removeBoardConversationsForStream,
  useBoardPosts,
} from "./board-store"
import { seedConversationMessages } from "./conversation-messages-store"
import type { BoardPost, BoardPostMessage, ConversationWithStaleness } from "@threahq/types"

const WORKSPACE_ID = "ws_1"

function makeConversation(id: string, lastActivityAt: string): ConversationWithStaleness {
  return {
    id,
    streamId: "stream_1",
    workspaceId: WORKSPACE_ID,
    messageIds: ["m1"],
    participantIds: ["usr_1"],
    secondaryMessageIds: [],
    topicSummary: id,
    summary: null,
    completenessScore: 4,
    confidence: 0.8,
    status: "active",
    parentConversationId: null,
    lastActivityAt,
    createdAt: lastActivityAt,
    updatedAt: lastActivityAt,
    temporalStaleness: 0,
    effectiveCompleteness: 4,
  }
}

function makeMessage(id: string, streamId = "stream_1"): BoardPostMessage {
  return {
    id,
    streamId,
    authorId: "usr_1",
    authorType: "user",
    contentMarkdown: id,
    reactions: {},
    attachments: [],
    linkPreviews: [],
    createdAt: "2026-06-22T12:00:00.000Z",
    editedAt: null,
  }
}

function makePost(id: string, lastActivityAt: string, recentMessages: BoardPostMessage[] = []): BoardPost {
  const conversation = makeConversation(id, lastActivityAt)
  const openingMessage = makeMessage("m1")
  return {
    conversation,
    openingMessage,
    recentMessages,
    totalReplies: recentMessages.length,
    streamIds: [...new Set([conversation.streamId, openingMessage.streamId, ...recentMessages.map((m) => m.streamId)])],
    settlingMessageIds: [],
    isMine: false,
  }
}

async function readBoard() {
  return db.conversations
    .where("[workspaceId+_lastActivityMs]")
    .between([WORKSPACE_ID, Dexie.minKey], [WORKSPACE_ID, Dexie.maxKey])
    .reverse()
    .toArray()
}

beforeEach(async () => {
  await db.conversations.clear()
  await db.conversationMessages.clear()
  resetConversationMessageSnapshots()
})

describe("seedBoardPosts", () => {
  it("orders the feed by last activity, newest first", async () => {
    await seedBoardPosts(WORKSPACE_ID, [
      makePost("conv_old", "2026-06-20T12:00:00.000Z"),
      makePost("conv_new", "2026-06-22T12:00:00.000Z"),
      makePost("conv_mid", "2026-06-21T12:00:00.000Z"),
    ])
    expect((await readBoard()).map((p) => p.id)).toEqual(["conv_new", "conv_mid", "conv_old"])
  })

  it("keeps a newer socket topic when an older fetched page is ingested later", async () => {
    const newer = makePost("conv_1", "2026-06-20T12:00:00.000Z")
    newer.conversation = {
      ...newer.conversation,
      topicSummary: "socket topic",
      topicSummarySource: "explicit",
      topicSummaryRevision: 4,
    }
    await seedBoardPosts(WORKSPACE_ID, [newer])
    const delayed = makePost("conv_1", "2026-06-21T12:00:00.000Z")
    delayed.conversation = {
      ...delayed.conversation,
      topicSummary: "stale fetched topic",
      topicSummarySource: "generated",
      topicSummaryRevision: 2,
    }

    await seedBoardPosts(WORKSPACE_ID, [delayed])

    expect(await db.conversations.get([WORKSPACE_ID, "conv_1"])).toMatchObject({
      conversation: {
        lastActivityAt: "2026-06-21T12:00:00.000Z",
        topicSummary: "socket topic",
        topicSummaryRevision: 4,
      },
    })
  })

  it("should keep a refreshed card whole when a page from before its opening message left lands later", async () => {
    const before = makePost("conv_1", "2026-06-20T12:00:00.000Z")
    const after = makePost("conv_1", "2026-06-21T12:00:00.000Z")
    after.conversation = { ...after.conversation, messageIds: ["m2"], updatedAt: "2026-06-21T12:00:00.000Z" }
    after.openingMessage = makeMessage("m2", "stream_thread")
    after.streamIds = ["stream_thread"]
    await seedBoardPosts(WORKSPACE_ID, [after])

    await seedBoardPosts(WORKSPACE_ID, [before])

    expect(await db.conversations.get([WORKSPACE_ID, "conv_1"])).toMatchObject({
      openingMessage: { id: "m2" },
      streamIds: ["stream_thread"],
    })
  })

  it("should keep activity the socket delivered when a page fetched before it lands later", async () => {
    const fetched = makePost("conv_1", "2026-06-20T12:00:00.000Z")
    await seedBoardPosts(WORKSPACE_ID, [fetched])
    await mergeBoardConversation(WORKSPACE_ID, "conv_1", {
      ...fetched.conversation,
      messageIds: [...fetched.conversation.messageIds, "msg_reply"],
      lastActivityAt: "2026-06-21T12:00:00.000Z",
      updatedAt: "2026-06-21T12:00:00.000Z",
    })

    await seedBoardPosts(WORKSPACE_ID, [fetched])

    expect(await db.conversations.get([WORKSPACE_ID, "conv_1"])).toMatchObject({
      _lastActivityMs: Date.parse("2026-06-21T12:00:00.000Z"),
      conversation: {
        lastActivityAt: "2026-06-21T12:00:00.000Z",
        messageIds: [...fetched.conversation.messageIds, "msg_reply"],
      },
    })
  })
})

describe("mergeBoardConversation", () => {
  it("merges the aggregate, re-sorts on activity, and keeps the cached preview of members", async () => {
    await seedBoardPosts(WORKSPACE_ID, [
      makePost("conv_1", "2026-06-20T12:00:00.000Z", [makeMessage("r1")]),
      makePost("conv_2", "2026-06-21T12:00:00.000Z"),
    ])
    const conversation = {
      ...makeConversation("conv_1", "2026-06-22T12:00:00.000Z"),
      messageIds: ["m1", "r1"],
    }
    const merged = await mergeBoardConversation(WORKSPACE_ID, "conv_1", conversation)
    expect(merged).toBe(true)
    const board = await readBoard()
    expect(board.map((p) => p.id)).toEqual(["conv_1", "conv_2"])
    expect(board[0]?.recentMessages.map((m) => m.id)).toEqual(["r1"])
  })

  it("drops a re-filed message from the preview when it leaves the membership", async () => {
    await seedBoardPosts(WORKSPACE_ID, [
      makePost("conv_1", "2026-06-20T12:00:00.000Z", [makeMessage("r1"), makeMessage("r2")]),
    ])
    const conversation = {
      ...makeConversation("conv_1", "2026-06-22T12:00:00.000Z"),
      messageIds: ["m1", "r1"],
    }
    const merged = await mergeBoardConversation(WORKSPACE_ID, "conv_1", conversation)
    expect(merged).toBe(true)
    expect((await db.conversations.get([WORKSPACE_ID, "conv_1"]))?.recentMessages.map((m) => m.id)).toEqual(["r1"])
  })

  it("reports unhandled when the opening itself moved away, so the caller refetches", async () => {
    await seedBoardPosts(WORKSPACE_ID, [makePost("conv_1", "2026-06-20T12:00:00.000Z", [makeMessage("r1")])])
    const conversation = {
      ...makeConversation("conv_1", "2026-06-22T12:00:00.000Z"),
      messageIds: ["r1"],
    }
    const merged = await mergeBoardConversation(WORKSPACE_ID, "conv_1", conversation)
    expect(merged).toBe(false)
    expect((await db.conversations.get([WORKSPACE_ID, "conv_1"]))?.conversation.messageIds).toEqual(["r1"])
  })

  it("returns false when the card isn't cached (caller hydrates instead)", async () => {
    const merged = await mergeBoardConversation(
      WORKSPACE_ID,
      "conv_absent",
      makeConversation("conv_absent", "2026-06-22T12:00:00.000Z")
    )
    expect(merged).toBe(false)
    expect(await readBoard()).toHaveLength(0)
  })

  it("drops the card when the conversation is emptied (its last message threaded off / reassigned)", async () => {
    await seedBoardPosts(WORKSPACE_ID, [
      makePost("conv_1", "2026-06-20T12:00:00.000Z"),
      makePost("conv_2", "2026-06-21T12:00:00.000Z"),
    ])
    const emptied = { ...makeConversation("conv_1", "2026-06-22T12:00:00.000Z"), messageIds: [] }
    const merged = await mergeBoardConversation(WORKSPACE_ID, "conv_1", emptied)
    expect(merged).toBe(true)
    expect((await readBoard()).map((p) => p.id)).toEqual(["conv_2"])
  })
})

describe("putOptimisticBoardPost", () => {
  const input = {
    conversationId: "conv_new",
    messageId: "msg_1",
    streamId: "stream_1",
    authorId: "usr_1",
    contentMarkdown: "just posted",
    rootStreamId: "stream_1",
    rootStreamType: "channel" as const,
    createdAt: "2026-06-22T12:00:00.000Z",
  }

  it("slots a pending card keyed by the real conversation id, renderable from the send alone", async () => {
    await putOptimisticBoardPost(WORKSPACE_ID, input)
    const row = await db.conversations.get([WORKSPACE_ID, "conv_new"])
    expect(row).toMatchObject({
      id: "conv_new",
      workspaceId: WORKSPACE_ID,
      _status: "pending",
      openingMessage: expect.objectContaining({ id: "msg_1", contentMarkdown: "just posted", authorId: "usr_1" }),
      isMine: true,
      rootStreamType: "channel",
      settlingMessageIds: [],
    })
    expect(row?.conversation.status).toBe("active")
    expect(row?.conversation.messageIds).toEqual(["msg_1"])
  })

  it("is insert-if-absent: never overwrites an existing row (echo/refetch won, or the stub is already down)", async () => {
    await seedBoardPosts(WORKSPACE_ID, [makePost("conv_new", "2026-06-22T12:00:09.000Z")])
    await putOptimisticBoardPost(WORKSPACE_ID, input)
    const row = await db.conversations.get([WORKSPACE_ID, "conv_new"])
    expect(row?._status).toBeUndefined()
    expect(row?.openingMessage?.id).toBe("m1")
  })
})

describe("reconcileOptimisticBoardPost (new-scratchpad drain refine)", () => {
  const stub = {
    conversationId: "conv_new",
    messageId: "temp_scratch",
    streamId: "draft_1",
    authorId: "usr_1",
    contentMarkdown: "client markdown",
    rootStreamId: "draft_1",
    rootStreamType: "scratchpad" as const,
    createdAt: "2026-06-22T12:00:00.000Z",
  }
  const real = {
    ...stub,
    messageId: "msg_real",
    streamId: "stream_real",
    rootStreamId: "stream_real",
    contentMarkdown: "server markdown",
  }

  it("drain beat the echo (still pending): replaces the stub wholesale with the real ids", async () => {
    await putOptimisticBoardPost(WORKSPACE_ID, stub)
    await reconcileOptimisticBoardPost(WORKSPACE_ID, real)
    const row = await db.conversations.get([WORKSPACE_ID, "conv_new"])
    expect(row).toMatchObject({
      _status: "pending",
      conversation: { streamId: "stream_real", messageIds: ["msg_real"] },
      openingMessage: { id: "msg_real", contentMarkdown: "server markdown" },
    })
  })

  it("echo won first: patches the real opening/stream onto the reconciled aggregate without a duplicate", async () => {
    await putOptimisticBoardPost(WORKSPACE_ID, stub)
    await mergeBoardConversation(WORKSPACE_ID, "conv_new", {
      ...makeConversation("conv_new", "2026-06-22T12:00:05.000Z"),
      streamId: "stream_real",
      messageIds: ["msg_real"],
    })
    const afterEcho = await db.conversations.get([WORKSPACE_ID, "conv_new"])
    expect(afterEcho?._status).toBeUndefined()
    expect(afterEcho?.openingMessage?.id).toBe("temp_scratch")
    expect(afterEcho?.openingMessage?.id).not.toBe(afterEcho?.conversation.messageIds[0])

    await reconcileOptimisticBoardPost(WORKSPACE_ID, real)
    const row = await db.conversations.get([WORKSPACE_ID, "conv_new"])
    expect(row?._status).toBeUndefined()
    expect(row).toMatchObject({
      openingMessage: { id: "msg_real", contentMarkdown: "server markdown" },
      conversation: { streamId: "stream_real", messageIds: ["msg_real"] },
    })
  })

  it("should reconcile into the composing account database when the account switched mid-send", async () => {
    const previous = getActiveDb()
    const composing = new ThreaDatabase("board_reconcile_composing")
    const replacement = new ThreaDatabase("board_reconcile_replacement")
    try {
      setActiveDb(composing)
      await putOptimisticBoardPost(WORKSPACE_ID, stub)
      setActiveDb(replacement)

      await reconcileOptimisticBoardPost(WORKSPACE_ID, real, composing)

      const row = await composing.conversations.get([WORKSPACE_ID, "conv_new"])
      expect({
        composingOpening: row?.openingMessage?.id,
        replacementRow: await replacement.conversations.get([WORKSPACE_ID, "conv_new"]),
      }).toEqual({ composingOpening: "msg_real", replacementRow: undefined })
    } finally {
      setActiveDb(previous)
      await composing.delete()
      await replacement.delete()
    }
  })

  it("cancelled mid-send (no row): does NOT resurrect the card", async () => {
    await reconcileOptimisticBoardPost(WORKSPACE_ID, real)
    expect(await db.conversations.get([WORKSPACE_ID, "conv_new"])).toBeUndefined()
  })
})

describe("deleteOptimisticBoardPost", () => {
  const input = {
    conversationId: "conv_new",
    messageId: "temp_scratch",
    streamId: "draft_1",
    authorId: "usr_1",
    contentMarkdown: "just posted",
    rootStreamId: "draft_1",
    rootStreamType: "scratchpad" as const,
    createdAt: "2026-06-22T12:00:00.000Z",
  }

  it("drops a pending stub (a cancelled queued post) so it doesn't linger as a phantom", async () => {
    await putOptimisticBoardPost(WORKSPACE_ID, input)
    await deleteOptimisticBoardPost(WORKSPACE_ID, "conv_new")
    expect(await db.conversations.get([WORKSPACE_ID, "conv_new"])).toBeUndefined()
  })

  it("leaves a reconciled card alone (a stale cancel must not delete a committed post)", async () => {
    await seedBoardPosts(WORKSPACE_ID, [makePost("conv_new", "2026-06-22T12:00:00.000Z")])
    await deleteOptimisticBoardPost(WORKSPACE_ID, "conv_new")
    expect(await db.conversations.get([WORKSPACE_ID, "conv_new"])).toBeDefined()
  })
})

function scopedPost(id: string, streamId: string, rootStreamId: string): BoardPost {
  const base = makePost(id, "2026-06-22T12:00:00.000Z")
  return { ...base, conversation: { ...base.conversation, streamId }, rootStreamId }
}

describe("setBoardRootArchived", () => {
  it("flips only the rows of this workspace whose anchor or root is the stream", async () => {
    await seedBoardPosts(WORKSPACE_ID, [
      scopedPost("conv_root", "thread_1", "chan_1"),
      scopedPost("conv_anchor", "chan_1", "chan_1"),
      scopedPost("conv_other", "chan_2", "chan_2"),
    ])
    await seedBoardPosts("ws_2", [scopedPost("conv_ws2", "chan_1", "chan_1")])

    await setBoardRootArchived(WORKSPACE_ID, ["chan_1"], true)

    expect(await db.conversations.get([WORKSPACE_ID, "conv_root"])).toMatchObject({ rootArchived: true })
    expect(await db.conversations.get([WORKSPACE_ID, "conv_anchor"])).toMatchObject({ rootArchived: true })
    expect((await db.conversations.get([WORKSPACE_ID, "conv_other"]))?.rootArchived).toBeUndefined()
    expect((await db.conversations.get(["ws_2", "conv_ws2"]))?.rootArchived).toBeUndefined()
  })
})

describe("removeBoardConversationsForStream", () => {
  it("deletes only the rows of this workspace the stream contributes", async () => {
    await seedBoardPosts(WORKSPACE_ID, [
      scopedPost("conv_root", "thread_1", "chan_1"),
      scopedPost("conv_anchor", "chan_1", "chan_1"),
      scopedPost("conv_other", "chan_2", "chan_2"),
    ])
    await seedBoardPosts("ws_2", [scopedPost("conv_ws2", "chan_1", "chan_1")])

    await removeBoardConversationsForStream(WORKSPACE_ID, "chan_1")

    expect(await db.conversations.get([WORKSPACE_ID, "conv_root"])).toBeUndefined()
    expect(await db.conversations.get([WORKSPACE_ID, "conv_anchor"])).toBeUndefined()
    expect(await db.conversations.get([WORKSPACE_ID, "conv_other"])).toBeDefined()
    expect(await db.conversations.get(["ws_2", "conv_ws2"])).toBeDefined()
  })
})

describe("mergeBoardConversation — backfill-store pruning", () => {
  it("drops a re-filed message's backfilled row so the merged view can't resurrect it", async () => {
    await seedBoardPosts(WORKSPACE_ID, [
      makePost("conv_1", "2026-06-20T12:00:00.000Z", [makeMessage("r_old"), makeMessage("r_moved")]),
    ])
    await seedConversationMessages(WORKSPACE_ID, "conv_1", [makeMessage("r_old"), makeMessage("r_moved")])

    await mergeBoardConversation(WORKSPACE_ID, "conv_1", {
      ...makeConversation("conv_1", "2026-06-22T12:00:00.000Z"),
      messageIds: ["m1", "r_old"],
    })

    await waitFor(async () =>
      expect((await db.conversationMessages.toArray()).map((row) => row.messageId)).toEqual(["r_old"])
    )
    const board = await readBoard()
    expect(board[0]?.recentMessages.map((m) => m.id)).toEqual(["r_old"])
  })
})

async function topicsByWorkspace() {
  return (await db.conversations.toArray()).map((row) => ({
    workspaceId: row.workspaceId,
    id: row.id,
    topic: row.conversation.topicSummary,
    status: row._status,
  }))
}

describe("workspace isolation — a copied stream keeps its conversation and message ids in the partner workspace", () => {
  it("keeps the same conversation id separate per workspace and never merges a title across them", async () => {
    const socketTopic = {
      topicSummary: "socket topic in a",
      topicSummarySource: "explicit" as const,
      topicSummaryRevision: 4,
    }
    const inA = makePost("conv_1", "2026-06-20T12:00:00.000Z")
    await seedBoardPosts("ws_a", [{ ...inA, conversation: { ...inA.conversation, ...socketTopic } }])

    const inB = makePost("conv_1", "2026-06-21T12:00:00.000Z")
    await seedBoardPosts("ws_b", [
      {
        ...inB,
        conversation: {
          ...inB.conversation,
          topicSummary: "generated topic in b",
          topicSummarySource: "generated",
          topicSummaryRevision: 2,
        },
      },
    ])

    expect(await topicsByWorkspace()).toEqual([
      { workspaceId: "ws_a", id: "conv_1", topic: "socket topic in a", status: undefined },
      { workspaceId: "ws_b", id: "conv_1", topic: "generated topic in b", status: undefined },
    ])
  })
})

describe("board reads across a workspace switch", () => {
  it("should report the feed as loading right after the workspace changes, then settle on the new workspace's feed", async () => {
    await seedBoardPosts("ws_a", [makePost("conv_a", "2026-06-20T12:00:00.000Z")])
    await seedBoardPosts("ws_b", [makePost("conv_b", "2026-06-21T12:00:00.000Z")])
    const { result, rerender } = renderHook(({ workspaceId }) => useBoardPosts(workspaceId), {
      initialProps: { workspaceId: "ws_a" },
    })
    await waitFor(() => expect(result.current?.map((row) => row.id)).toEqual(["conv_a"]))

    rerender({ workspaceId: "ws_b" })
    const rightAfterSwitch = result.current

    expect(rightAfterSwitch).toBeUndefined()
    await waitFor(() => expect(result.current?.map((row) => row.id)).toEqual(["conv_b"]))
  })
})
