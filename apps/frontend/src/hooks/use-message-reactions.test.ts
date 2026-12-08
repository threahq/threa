import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { QueryClient } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import { StreamConnectionErrorCodes, type Message } from "@threahq/types"
import { toast } from "sonner"
import { ApiError } from "@/api"
import { messagesApi, type ReactionAnswer } from "@/api/messages"
import { db, type CachedEvent } from "@/db"
import { applyReactionAnswer, registerStreamSocketHandlers } from "@/sync/stream-sync"
import * as syncEngineModule from "@/sync/sync-engine"
import { enqueueOperation, processOperationQueue } from "@/sync/operation-queue"
import * as workspaceEmojiModule from "./use-workspace-emoji"
import * as workspacesModule from "./use-workspaces"
import { useMessageReactions } from "./use-message-reactions"

const mockKickOperationQueue = vi.fn()
// Applied reaction sequences are remembered per stream for the module's lifetime, so each test reacts in a fresh stream.
let streamId = ""
let streamCount = 0

function setup() {
  return renderHook(() => useMessageReactions("ws_1", "msg_1")).result
}

function answer(reaction: ReactionAnswer["reaction"]): ReactionAnswer {
  return { message: { id: "msg_1", streamId: streamId } as Message, reaction }
}

function reactionEvent(reaction: { emoji: string; userId: string; sequence?: string }) {
  return { workspaceId: "ws_1", streamId, messageId: "msg_1", ...reaction }
}

function cachedMessage(reactions: Record<string, string[]>): CachedEvent {
  return {
    id: "evt_1",
    workspaceId: "ws_1",
    streamId: streamId,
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
  streamId = `stream_${++streamCount}`
  mockKickOperationQueue.mockReset()
  await db.pendingOperations.clear()
  await db.events.clear()
  await db.conversationMessages.clear()
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    kickOperationQueue: mockKickOperationQueue,
  } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)
  vi.spyOn(workspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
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
      await reactions.current.removeReaction("👎")
    })

    expect({ errors: errorToast.mock.calls, queued: await queuedOperations() }).toEqual({
      errors: [],
      queued: [
        { type: "add_reaction", payload: { messageId: "msg_1", emoji: "👍", key: "👍" } },
        { type: "remove_reaction", payload: { messageId: "msg_1", emoji: "👎", key: "👎" } },
      ],
    })
  })

  describe("offline", () => {
    const replayService = {
      add: async (wid: string, mid: string, emoji: string) =>
        applyReactionAnswer(wid, await messagesApi.addReaction(wid, mid, emoji), "added"),
      remove: async (wid: string, mid: string, emoji: string) =>
        applyReactionAnswer(wid, await messagesApi.removeReaction(wid, mid, emoji), "removed"),
    }

    function replay() {
      return processOperationQueue(
        { update: vi.fn(), delete: vi.fn() },
        replayService,
        undefined,
        undefined,
        () => true,
        () => {}
      )
    }

    beforeEach(() => {
      vi.spyOn(workspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue({
        emojis: [],
        emojiWeights: {},
        toEmoji: () => null,
        fromEmoticon: () => null,
        toShortcode: (emoji) => (emoji === "👍" ? "thumbsup" : null),
        getEmoji: () => undefined,
      })
    })

    it("should show a queued add at once and queue what its undo needs", async () => {
      await db.events.put(cachedMessage({}))
      vi.spyOn(messagesApi, "addReaction").mockRejectedValue(new TypeError("Failed to fetch"))
      const reactions = setup()

      await act(() => reactions.current.addReaction("👍"))

      expect({ reactions: await cachedReactions(), queued: await queuedOperations() }).toEqual({
        reactions: { ":thumbsup:": ["usr_me"] },
        queued: [
          {
            type: "add_reaction",
            payload: { messageId: "msg_1", emoji: "👍", streamId, key: ":thumbsup:", userId: "usr_me" },
          },
        ],
      })
    })

    describe("against a server holding the reaction", () => {
      /** The server side of usr_me's :thumbsup: on msg_1: a repeat is a no-op answered without a sequence. */
      function createServer(reacted: boolean) {
        const server = {
          reacted,
          online: false,
          loseNextResponse: false,
          events: [] as Array<{ name: "reaction:added" | "reaction:removed"; sequence: string }>,
          /** The screen as each request leaves and as each event lands. */
          screens: [] as Array<Record<string, string[]> | undefined>,
        }
        let sequence = 10
        const respond = (change: "added" | "removed"): ReactionAnswer => {
          if (!server.online) throw new TypeError("Failed to fetch")
          const changed = server.reacted !== (change === "added")
          server.reacted = change === "added"
          const reaction = { emoji: ":thumbsup:", userId: "usr_me" }
          if (changed) {
            const event = { name: `reaction:${change}` as const, sequence: String(++sequence) }
            server.events.push(event)
            Object.assign(reaction, { sequence: event.sequence })
          }
          if (server.loseNextResponse) {
            server.loseNextResponse = false
            throw new TypeError("Failed to fetch")
          }
          return answer(reaction)
        }
        vi.spyOn(messagesApi, "addReaction").mockImplementation(async () => {
          server.screens.push(await cachedReactions())
          return respond("added")
        })
        vi.spyOn(messagesApi, "removeReaction").mockImplementation(async () => {
          server.screens.push(await cachedReactions())
          return respond("removed")
        })
        return server
      }

      async function emitServerEvents(server: ReturnType<typeof createServer>) {
        const { socket, emit } = createTestSocket()
        const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())
        for (const { name, sequence } of server.events) {
          await emit(name, reactionEvent({ emoji: ":thumbsup:", userId: "usr_me", sequence }))
          server.screens.push(await cachedReactions())
        }
        cleanup()
      }

      async function outcome(server: ReturnType<typeof createServer>) {
        return { screen: await cachedReactions(), server: server.reacted, queued: await queuedOperations() }
      }

      it("should end unreacted when a queued add is taken back after reconnecting, before the queue drains", async () => {
        await db.events.put(cachedMessage({}))
        const server = createServer(false)
        const reactions = setup()
        await act(() => reactions.current.addReaction("👍"))
        server.online = true

        await act(() => reactions.current.removeReaction(":thumbsup:"))
        const beforeDrain = await cachedReactions()
        await replay()
        await emitServerEvents(server)

        expect({ beforeDrain, ...(await outcome(server)) }).toEqual({
          beforeDrain: {},
          screen: {},
          server: false,
          queued: [],
        })
      })

      it("should replay a removal after the add it follows, even while that add waits out a backoff", async () => {
        await db.events.put(cachedMessage({}))
        const server = createServer(false)
        const reactions = setup()
        await act(() => reactions.current.addReaction("👍"))
        const backoffUntil = Date.now() + 5_000
        await db.pendingOperations
          .toCollection()
          .modify({ startedAt: Date.now(), retryCount: 4, retryAfter: backoffUntil })
        server.online = true

        await act(() => reactions.current.removeReaction(":thumbsup:"))
        const retryAt = await replay()
        const duringBackoff = { server: server.reacted, queued: (await queuedOperations()).map(({ type }) => type) }
        await db.pendingOperations.toCollection().modify({ retryAfter: 0 })
        await replay()
        await emitServerEvents(server)

        expect({ retryAt, duringBackoff, ...(await outcome(server)) }).toEqual({
          retryAt: backoffUntil,
          duringBackoff: { server: false, queued: ["add_reaction", "remove_reaction"] },
          screen: {},
          server: false,
          queued: [],
        })
      })

      it("should drop the changes queued behind a refused reaction and undo to the server's state once", async () => {
        await db.events.put(cachedMessage({}))
        createServer(false)
        const reactions = setup()
        await act(async () => {
          await reactions.current.addReaction("👍")
          await reactions.current.removeReaction(":thumbsup:")
          await reactions.current.addReaction("👍")
        })
        vi.spyOn(messagesApi, "addReaction").mockRejectedValue(
          new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused")
        )
        const errorToast = vi.spyOn(toast, "error").mockReturnValue("e6")

        await expect(replay()).resolves.toBeNull()

        expect({
          screen: await cachedReactions(),
          errors: errorToast.mock.calls,
          queued: await queuedOperations(),
        }).toEqual({ screen: {}, errors: [["Couldn't add that reaction."]], queued: [] })
      })

      it("should never show a reaction added and taken back offline while both replay and echo", async () => {
        await db.events.put(cachedMessage({}))
        const server = createServer(false)
        const reactions = setup()
        await act(async () => {
          await reactions.current.addReaction("👍")
          await reactions.current.removeReaction(":thumbsup:")
        })
        server.online = true
        server.screens = []

        await replay()
        await emitServerEvents(server)

        expect({ screens: server.screens, ...(await outcome(server)) }).toEqual({
          screens: [{}, {}, {}, {}],
          screen: {},
          server: false,
          queued: [],
        })
      })

      it("should hold every newer change to a message behind a change queued by an older build", async () => {
        await db.events.put(cachedMessage({ ":thumbsup:": ["usr_me"] }))
        const server = createServer(true)
        server.online = true
        await enqueueOperation("ws_1", "add_reaction", { messageId: "msg_1", emoji: "👍" })
        await db.pendingOperations.toCollection().modify({ retryCount: 4, retryAfter: Date.now() + 5_000 })
        const reactions = setup()

        await act(() => reactions.current.removeReaction(":thumbsup:"))
        await replay()

        expect({
          sent: vi.mocked(messagesApi.removeReaction).mock.calls.length,
          queued: (await queuedOperations()).map(({ type }) => type),
        }).toEqual({ sent: 0, queued: ["add_reaction", "remove_reaction"] })
      })
    })
  })

  it("should remove the reaction under its stored key when it was stored as an alias or as a deleted custom emoji's :name:", async () => {
    vi.spyOn(workspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue({
      emojis: [],
      emojiWeights: {},
      toEmoji: () => "👍",
      fromEmoticon: () => null,
      toShortcode: () => null,
      getEmoji: (name: string) =>
        name === "+1" || name === "thumbsup" ? ({ shortcode: "+1", aliases: ["thumbsup"] } as never) : undefined,
    })
    const added = vi.spyOn(messagesApi, "addReaction").mockResolvedValue(answer(undefined))
    const removed = vi.spyOn(messagesApi, "removeReaction").mockResolvedValue(answer(undefined))
    const reactions = setup()

    await act(async () => {
      await reactions.current.toggleReaction("+1", { ":thumbsup:": ["usr_me"] }, "usr_me")
      await reactions.current.toggleByEmoji(":party_parrot:", { ":party_parrot:": ["usr_me"] }, "usr_me")
    })

    expect({
      removedKeys: removed.mock.calls.map((call) => call[2]),
      added: added.mock.calls.length,
    }).toEqual({ removedKeys: [":thumbsup:", ":party_parrot:"], added: 0 })
  })

  it("should show the actor's reaction from the request's answer, before any event from the server", async () => {
    await db.events.put(cachedMessage({ ":fire:": ["usr_other"] }))
    vi.spyOn(messagesApi, "addReaction").mockResolvedValue(
      answer({ emoji: ":thumbsup:", userId: "usr_me", sequence: "2" })
    )
    vi.spyOn(messagesApi, "removeReaction").mockResolvedValue(
      answer({ emoji: ":thumbsup:", userId: "usr_me", sequence: "3" })
    )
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
    vi.spyOn(messagesApi, "addReaction").mockResolvedValue(
      answer({ emoji: ":thumbsup:", userId: "usr_me", sequence: "3" })
    )
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())
    const reactions = setup()

    await emit("reaction:added", reactionEvent({ emoji: ":thumbsup:", userId: "usr_other", sequence: "2" }))
    await act(() => reactions.current.addReaction("👍"))
    const afterAnswer = await cachedRow()
    vi.spyOn(Date, "now").mockReturnValue((afterAnswer?._cachedAt ?? 0) + 60_000)
    await emit("reaction:added", reactionEvent({ emoji: ":thumbsup:", userId: "usr_me", sequence: "3" }))
    cleanup()

    expect({ reactions: await cachedReactions(), row: await cachedRow() }).toEqual({
      reactions: { ":thumbsup:": ["usr_other", "usr_me"] },
      row: afterAnswer,
    })
  })

  it("should keep a reaction removed right after adding it while the late events arrive", async () => {
    await db.events.put(cachedMessage({}))
    const wave = { emoji: ":wave:", userId: "usr_me" }
    vi.spyOn(messagesApi, "addReaction").mockResolvedValue(answer({ ...wave, sequence: "2" }))
    vi.spyOn(messagesApi, "removeReaction").mockResolvedValue(answer({ ...wave, sequence: "3" }))
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())
    const reactions = setup()

    await act(() => reactions.current.addReaction("👋"))
    const afterAddAnswer = await cachedReactions()
    await act(() => reactions.current.removeReaction("👋"))
    const afterRemoveAnswer = await cachedReactions()
    await emit("reaction:added", reactionEvent({ ...wave, sequence: "2" }))
    const afterAddEvent = await cachedReactions()
    await emit("reaction:removed", reactionEvent({ ...wave, sequence: "3" }))
    const afterRemoveEvent = await cachedReactions()
    await emit("reaction:added", reactionEvent({ emoji: ":tada:", userId: "usr_other", sequence: "4" }))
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
