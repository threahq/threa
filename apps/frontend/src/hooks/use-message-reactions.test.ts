import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { QueryClient } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import { StreamConnectionErrorCodes, type Message } from "@threahq/types"
import { toast } from "sonner"
import { ApiError } from "@/api"
import { messagesApi, type ReactionAnswer } from "@/api/messages"
import { db, type CachedEvent } from "@/db"
import { registerStreamSocketHandlers } from "@/sync/stream-sync"
import * as syncEngineModule from "@/sync/sync-engine"
import * as workspaceEmojiModule from "./use-workspace-emoji"
import { useMessageReactions } from "./use-message-reactions"

const mockKickOperationQueue = vi.fn()
const STREAM_ID = "stream_1"

function setup() {
  return renderHook(() => useMessageReactions("ws_1", "msg_1")).result
}

function answer(reaction: ReactionAnswer["reaction"]): ReactionAnswer {
  return { message: { id: "msg_1", streamId: STREAM_ID } as Message, reaction }
}

function cachedMessage(reactions: Record<string, string[]>): CachedEvent {
  return {
    id: "evt_1",
    workspaceId: "ws_1",
    streamId: STREAM_ID,
    sequence: "1",
    _sequenceNum: 1,
    eventType: "message_created",
    payload: { messageId: "msg_1", contentMarkdown: "hi", reactions },
    actorId: "usr_author",
    actorType: "user",
    createdAt: "2026-12-01T10:00:00.000Z",
    _cachedAt: 1,
  }
}

async function cachedRow() {
  return db.events.get(["ws_1", "evt_1"])
}

async function cachedReactions() {
  return ((await cachedRow())?.payload as { reactions?: Record<string, string[]> } | undefined)?.reactions
}

function createTestSocket() {
  const handlers = new Map<string, Set<(payload: unknown) => Promise<void>>>()
  const socket = {
    on(event: string, handler: (payload: unknown) => Promise<void>) {
      handlers.set(event, (handlers.get(event) ?? new Set()).add(handler))
      return this
    },
    off(event: string, handler: (payload: unknown) => Promise<void>) {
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

async function queuedOperations() {
  return (await db.pendingOperations.toArray()).map(({ type, payload }) => ({ type, payload }))
}

beforeEach(async () => {
  vi.restoreAllMocks()
  mockKickOperationQueue.mockReset()
  await db.pendingOperations.clear()
  await db.events.clear()
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    kickOperationQueue: mockKickOperationQueue,
  } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)
  vi.spyOn(workspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue({
    emojis: [],
    emojiWeights: {},
    toEmoji: () => null,
    fromEmoticon: () => null,
    toShortcode: () => null,
    getEmoji: () => undefined,
  })
})

describe("useMessageReactions", () => {
  it("should toast an error and not queue the reaction when the server refuses it permanently", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("e1")
    vi.spyOn(messagesApi, "addReaction").mockRejectedValue(
      new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused")
    )
    vi.spyOn(messagesApi, "removeReaction").mockRejectedValue(
      new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused")
    )
    const reactions = setup()

    await act(async () => {
      await reactions.current.addReaction("👍")
      await reactions.current.removeReaction("👍")
    })

    expect({
      errors: errorToast.mock.calls,
      queued: await queuedOperations(),
      kicks: mockKickOperationQueue.mock.calls.length,
    }).toEqual({
      errors: [["Couldn't add that reaction."], ["Couldn't remove that reaction."]],
      queued: [],
      kicks: 0,
    })
  })

  it("should queue the reaction when the request fails without a server verdict", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("e2")
    vi.spyOn(messagesApi, "addReaction").mockRejectedValue(new TypeError("Failed to fetch"))
    vi.spyOn(messagesApi, "removeReaction").mockRejectedValue(new TypeError("Failed to fetch"))
    const reactions = setup()
    await act(async () => {
      await reactions.current.addReaction("👍")
      await reactions.current.removeReaction("👍")
    })

    expect({ errors: errorToast.mock.calls, queued: await queuedOperations() }).toEqual({
      errors: [],
      queued: [
        { type: "add_reaction", payload: { messageId: "msg_1", emoji: "👍" } },
        { type: "remove_reaction", payload: { messageId: "msg_1", emoji: "👍" } },
      ],
    })
  })

  it("removes an own reaction whose custom emoji no longer resolves by its :name: key, without a toast", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("e3")
    const add = vi.spyOn(messagesApi, "addReaction")
    const remove = vi
      .spyOn(messagesApi, "removeReaction")
      .mockResolvedValue(answer({ emoji: ":party_parrot:", userId: "usr_me" }))
    const reactions = setup()

    await act(async () => {
      await reactions.current.toggleReaction("party_parrot", { ":party_parrot:": ["usr_me"] }, "usr_me")
      await reactions.current.toggleReaction(":party_parrot:", { ":party_parrot:": ["usr_me"] }, "usr_me")
      await reactions.current.toggleByEmoji(":party_parrot:", { ":party_parrot:": ["usr_me"] }, "usr_me")
    })

    expect({ errors: errorToast.mock.calls, added: add.mock.calls, removed: remove.mock.calls }).toEqual({
      errors: [],
      added: [],
      removed: [
        ["ws_1", "msg_1", ":party_parrot:"],
        ["ws_1", "msg_1", ":party_parrot:"],
        ["ws_1", "msg_1", ":party_parrot:"],
      ],
    })
  })

  it("should show the actor's reaction from the request's answer, before any event from the server", async () => {
    await db.events.put(cachedMessage({ ":fire:": ["usr_other"] }))
    vi.spyOn(messagesApi, "addReaction").mockResolvedValue(answer({ emoji: ":thumbsup:", userId: "usr_me" }))
    vi.spyOn(messagesApi, "removeReaction").mockResolvedValue(answer({ emoji: ":thumbsup:", userId: "usr_me" }))
    const reactions = setup()

    await act(() => reactions.current.addReaction("👍"))
    const afterAdd = await cachedReactions()
    await act(() => reactions.current.removeReaction("👍"))

    expect({ afterAdd, afterRemove: await cachedReactions() }).toEqual({
      afterAdd: { ":fire:": ["usr_other"], ":thumbsup:": ["usr_me"] },
      afterRemove: { ":fire:": ["usr_other"] },
    })
  })

  it("should keep another user's reaction that landed before the answer, and leave the row alone on the actor's own later event", async () => {
    await db.events.put(cachedMessage({}))
    vi.spyOn(messagesApi, "addReaction").mockResolvedValue(answer({ emoji: ":thumbsup:", userId: "usr_me" }))
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", STREAM_ID, new QueryClient())
    const reactions = setup()

    await emit("reaction:added", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      messageId: "msg_1",
      emoji: ":thumbsup:",
      userId: "usr_other",
    })
    await act(() => reactions.current.addReaction("👍"))
    const afterAnswer = await cachedRow()
    await emit("reaction:added", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      messageId: "msg_1",
      emoji: ":thumbsup:",
      userId: "usr_me",
    })
    cleanup()

    expect({ reactions: await cachedReactions(), row: await cachedRow() }).toEqual({
      reactions: { ":thumbsup:": ["usr_other", "usr_me"] },
      row: afterAnswer,
    })
  })

  it("should keep a reaction removed right after adding it while the late events arrive", async () => {
    await db.events.put(cachedMessage({}))
    const wave = answer({ emoji: ":wave:", userId: "usr_me" })
    vi.spyOn(messagesApi, "addReaction").mockResolvedValue(wave)
    vi.spyOn(messagesApi, "removeReaction").mockResolvedValue(wave)
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", STREAM_ID, new QueryClient())
    const reactions = setup()
    const event = { workspaceId: "ws_1", streamId: STREAM_ID, messageId: "msg_1", emoji: ":wave:", userId: "usr_me" }

    await act(() => reactions.current.addReaction("👋"))
    const afterAddAnswer = await cachedReactions()
    await act(() => reactions.current.removeReaction("👋"))
    const afterRemoveAnswer = await cachedReactions()
    await emit("reaction:added", event)
    const afterAddEvent = await cachedReactions()
    await emit("reaction:removed", event)
    const afterRemoveEvent = await cachedReactions()
    await emit("reaction:added", { ...event, emoji: ":tada:", userId: "usr_other" })
    cleanup()

    expect({
      afterAddAnswer,
      afterRemoveAnswer,
      afterAddEvent,
      afterRemoveEvent,
      afterOtherSession: await cachedReactions(),
    }).toEqual({
      afterAddAnswer: { ":wave:": ["usr_me"] },
      afterRemoveAnswer: {},
      afterAddEvent: {},
      afterRemoveEvent: {},
      afterOtherSession: { ":tada:": ["usr_other"] },
    })
  })
})
