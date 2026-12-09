import { describe, it, expect, beforeEach } from "vitest"
import { waitFor } from "@testing-library/react"
import { QueryClient } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import type { BoardPostMessage, MemoEmbedSummary } from "@threahq/types"
import { db } from "@/db"
import { registerStreamSocketHandlers } from "./stream-sync"
import { seedConversationMessages, resetConversationMessageSnapshots } from "@/stores/conversation-messages-store"

const WS = "ws_1"
const STREAM = "stream_mirror"
const CONV = "conv_mirror"

function createTestSocket() {
  const handlers = new Map<string, Set<(payload: unknown) => void | Promise<void>>>()
  const socket = {
    on(event: string, handler: (payload: unknown) => void) {
      const set = handlers.get(event) ?? new Set()
      set.add(handler)
      handlers.set(event, set)
      return this
    },
    off(event: string, handler: (payload: unknown) => void) {
      handlers.get(event)?.delete(handler)
      return this
    },
  } as unknown as Socket
  return {
    socket,
    async emit(event: string, payload: unknown) {
      await Promise.all(Array.from(handlers.get(event) ?? []).map((handler) => handler(payload)))
    },
  }
}

function message(id: string): BoardPostMessage {
  return {
    id,
    streamId: STREAM,
    authorId: "usr_1",
    authorType: "user",
    contentMarkdown: `body ${id}`,
    reactions: {},
    attachments: [],
    linkPreviews: [],
    createdAt: "2026-07-01T10:00:00.000Z",
    editedAt: null,
  }
}

async function row(messageId: string, workspaceId = WS) {
  const cached = await db.conversationMessages.get([workspaceId, messageId])
  if (!cached) return null
  const { _cachedAt, ...rest } = cached
  return rest
}

const cachedShape = (overrides: Partial<BoardPostMessage> = {}) => ({
  ...message("m1"),
  ...overrides,
  messageId: "m1",
  conversationId: CONV,
  workspaceId: WS,
})

const memo = (title: string, version: number): MemoEmbedSummary => ({
  memoId: "memo_1",
  title,
  knowledgeType: "decision" as MemoEmbedSummary["knowledgeType"],
  memoType: "message" as MemoEmbedSummary["memoType"],
  tags: [title],
  updatedAt: "2026-07-01T10:00:00.000Z",
  version,
})

let emit: ReturnType<typeof createTestSocket>["emit"]
let cleanup: () => void

beforeEach(async () => {
  await db.events.clear()
  await db.conversationMessages.clear()
  resetConversationMessageSnapshots()
  cleanup?.()
  const testSocket = createTestSocket()
  emit = testSocket.emit
  cleanup = registerStreamSocketHandlers(testSocket.socket, WS, STREAM, new QueryClient())
  await seedConversationMessages(WS, CONV, [message("m1")])
})

describe("live patches mirror onto the conversation backfill store", () => {
  it("applies message:edited", async () => {
    await emit("message:edited", {
      workspaceId: WS,
      streamId: STREAM,
      event: {
        id: "evt_edit",
        streamId: STREAM,
        sequence: "2",
        eventType: "message_edited",
        createdAt: "2026-07-02T10:00:00.000Z",
        payload: { messageId: "m1", contentJson: null, contentMarkdown: "edited body" },
      },
    })

    expect(await row("m1")).toEqual(
      cachedShape({ contentMarkdown: "edited body", editedAt: "2026-07-02T10:00:00.000Z" })
    )
  })

  it("patches only its own workspace's row when a copied stream caches the same message id in another workspace", async () => {
    await seedConversationMessages("ws_other", CONV, [message("m1")])

    await emit("message:edited", {
      workspaceId: WS,
      streamId: STREAM,
      event: {
        id: "evt_edit",
        streamId: STREAM,
        sequence: "2",
        eventType: "message_edited",
        createdAt: "2026-07-02T10:00:00.000Z",
        payload: { messageId: "m1", contentJson: null, contentMarkdown: "edited body" },
      },
    })

    expect({ own: await row("m1"), other: await row("m1", "ws_other") }).toEqual({
      own: cachedShape({ contentMarkdown: "edited body", editedAt: "2026-07-02T10:00:00.000Z" }),
      other: { ...cachedShape(), workspaceId: "ws_other" },
    })
  })

  it("should apply the edit's memo summaries to the backfill row when message:edited carries them", async () => {
    await emit("message:edited", {
      workspaceId: WS,
      streamId: STREAM,
      event: {
        id: "evt_edit",
        streamId: STREAM,
        sequence: "2",
        eventType: "message_edited",
        createdAt: "2026-07-02T10:00:00.000Z",
        payload: {
          messageId: "m1",
          contentJson: null,
          contentMarkdown: "edited body",
          memoEmbeds: [memo("Edited", 2)],
        },
      },
    })

    expect((await row("m1"))?.memoEmbeds).toEqual([memo("Edited", 2)])
  })

  it("should replace the backfill row's memo summary when memo:updated arrives", async () => {
    await seedConversationMessages(WS, CONV, [{ ...message("m1"), memoEmbeds: [memo("Old", 1)] }])

    await emit("memo:updated", { workspaceId: WS, streamId: STREAM, memoId: "memo_1", summary: memo("New", 2) })

    await waitFor(async () => expect((await row("m1"))?.memoEmbeds).toEqual([memo("New", 2)]))
  })

  it("applies message:deleted", async () => {
    await emit("message:deleted", {
      workspaceId: WS,
      streamId: STREAM,
      messageId: "m1",
      deletedAt: "2026-07-03T10:00:00.000Z",
    })

    expect(await row("m1")).toEqual(cachedShape({ deletedAt: "2026-07-03T10:00:00.000Z" }))
  })
})
