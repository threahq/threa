import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { QueryClient } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import { StreamConnectionErrorCodes, type Message, type StreamBootstrap } from "@threahq/types"
import { toast } from "sonner"
import { ApiError } from "@/api"
import { messagesApi, type ReactionAnswer } from "@/api/messages"
import { db, type CachedEvent } from "@/db"
import { applyReactionAnswer, applyStreamBootstrap, registerStreamSocketHandlers } from "@/sync/stream-sync"
import * as syncEngineModule from "@/sync/sync-engine"
import { enqueueOperation, processOperationQueue } from "@/sync/operation-queue"
import { seedConversationMessages } from "@/stores/conversation-messages-store"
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

function bootstrapWith(reactions: Record<string, string[]>): StreamBootstrap {
  const { workspaceId: _workspaceId, _sequenceNum, _cachedAt, ...event } = cachedMessage(reactions)
  return {
    stream: {
      id: streamId,
      workspaceId: "ws_1",
      type: "channel",
      displayName: "test",
      slug: "test",
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "usr_author",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      archivedAt: null,
    },
    events: [event],
    members: [],
    botMemberIds: [],
    connectedWorkspaces: [],
    membership: null as unknown as StreamBootstrap["membership"],
    latestSequence: event.sequence,
    hasOlderEvents: false,
    syncMode: "replace",
    unreadCount: 0,
    mentionCount: 0,
    activityCount: 0,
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

    it("should hide a queued removal of an own reaction at once", async () => {
      await db.events.put(cachedMessage({ ":thumbsup:": ["usr_me", "usr_other"] }))
      vi.spyOn(messagesApi, "removeReaction").mockRejectedValue(new TypeError("Failed to fetch"))
      const reactions = setup()

      await act(() => reactions.current.removeReaction(":thumbsup:"))

      expect(await cachedReactions()).toEqual({ ":thumbsup:": ["usr_other"] })
    })

    it("should keep a queued add through its replay answer and echo", async () => {
      await db.events.put(cachedMessage({}))
      const add = vi.spyOn(messagesApi, "addReaction").mockRejectedValueOnce(new TypeError("Failed to fetch"))
      const reactions = setup()
      await act(() => reactions.current.addReaction("👍"))
      add.mockResolvedValue(answer({ emoji: ":thumbsup:", userId: "usr_me", sequence: "2" }))
      const { socket, emit } = createTestSocket()
      const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())

      await replay()
      const afterReplay = await cachedReactions()
      await emit("reaction:added", reactionEvent({ emoji: ":thumbsup:", userId: "usr_me", sequence: "2" }))
      cleanup()

      expect({ afterReplay, afterEcho: await cachedReactions(), queued: await queuedOperations() }).toEqual({
        afterReplay: { ":thumbsup:": ["usr_me"] },
        afterEcho: { ":thumbsup:": ["usr_me"] },
        queued: [],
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

      function ticks() {
        return new Promise((resolve) => setTimeout(resolve, 5))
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

      it("should end reacted when a queued removal is taken back after reconnecting, before the queue drains", async () => {
        await db.events.put(cachedMessage({ ":thumbsup:": ["usr_me"] }))
        const server = createServer(true)
        const reactions = setup()
        await act(() => reactions.current.removeReaction(":thumbsup:"))
        server.online = true

        await act(() => reactions.current.addReaction("👍"))
        const beforeDrain = await cachedReactions()
        await replay()
        await emitServerEvents(server)

        expect({ beforeDrain, ...(await outcome(server)) }).toEqual({
          beforeDrain: { ":thumbsup:": ["usr_me"] },
          screen: { ":thumbsup:": ["usr_me"] },
          server: true,
          queued: [],
        })
      })

      it("should end unreacted when an add committed with its answer lost is taken back while offline", async () => {
        await db.events.put(cachedMessage({}))
        const server = createServer(false)
        server.online = true
        server.loseNextResponse = true
        const reactions = setup()
        await act(() => reactions.current.addReaction("👍"))
        server.online = false

        await act(() => reactions.current.removeReaction(":thumbsup:"))
        server.online = true
        await replay()
        await emitServerEvents(server)

        expect(await outcome(server)).toEqual({ screen: {}, server: false, queued: [] })
      })

      it("should keep a replayed add through a bootstrap snapshot taken before it, and its echo", async () => {
        await db.events.put(cachedMessage({}))
        const server = createServer(false)
        const reactions = setup()
        await act(() => reactions.current.addReaction("👍"))
        await ticks()
        const snapshotAt = new Date().toISOString()
        await ticks()

        server.online = true
        await replay()
        await applyStreamBootstrap("ws_1", streamId, { ...bootstrapWith({}), snapshotAt })
        await emitServerEvents(server)

        expect(await outcome(server)).toEqual({ screen: { ":thumbsup:": ["usr_me"] }, server: true, queued: [] })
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

      it("should never hide a reaction removed and taken back offline while both replay and echo", async () => {
        await db.events.put(cachedMessage({ ":thumbsup:": ["usr_me"] }))
        const server = createServer(true)
        const reactions = setup()
        await act(async () => {
          await reactions.current.removeReaction(":thumbsup:")
          await reactions.current.addReaction("👍")
        })
        server.online = true
        server.screens = []

        await replay()
        await emitServerEvents(server)

        const reacted = { ":thumbsup:": ["usr_me"] }
        expect({ screens: server.screens, ...(await outcome(server)) }).toEqual({
          screens: [reacted, reacted, reacted, reacted],
          screen: reacted,
          server: true,
          queued: [],
        })
      })

      it("should keep a queued add and a queued removal through a bootstrap snapshot taken after them", async () => {
        await db.events.put(cachedMessage({ ":heart:": ["usr_me", "usr_other"] }))
        createServer(false)
        const reactions = setup()
        await act(async () => {
          await reactions.current.addReaction("👍")
          await reactions.current.removeReaction(":heart:")
        })
        await ticks()

        await applyStreamBootstrap("ws_1", streamId, {
          ...bootstrapWith({ ":heart:": ["usr_me", "usr_other"] }),
          snapshotAt: new Date().toISOString(),
        })

        expect(await cachedReactions()).toEqual({ ":heart:": ["usr_other"], ":thumbsup:": ["usr_me"] })
      })

      it("should keep a queued add on the conversation's copy of the message when the server's copy lands", async () => {
        await db.events.put(cachedMessage({}))
        createServer(false)
        const reactions = setup()
        await act(() => reactions.current.addReaction("👍"))

        await seedConversationMessages("ws_1", "conv_1", [
          {
            id: "msg_1",
            streamId,
            authorId: "usr_author",
            authorType: "user",
            contentMarkdown: "hi",
            reactions: {},
            attachments: [],
            linkPreviews: [],
            createdAt: "2026-12-01T10:00:00.000Z",
            editedAt: null,
          },
        ])

        expect((await db.conversationMessages.get(["ws_1", "msg_1"]))?.reactions).toEqual({
          ":thumbsup:": ["usr_me"],
        })
      })

      it("should drop changes made while a refused reaction was in flight, with one notice", async () => {
        await db.events.put(cachedMessage({}))
        const server = createServer(false)
        const reactions = setup()
        await act(() => reactions.current.addReaction("👍"))
        server.online = true
        const refused = new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused")
        vi.spyOn(messagesApi, "addReaction")
          .mockImplementationOnce(async () => {
            await reactions.current.removeReaction(":thumbsup:")
            await reactions.current.addReaction("👍")
            throw refused
          })
          .mockRejectedValue(refused)
        const errorToast = vi.spyOn(toast, "error").mockReturnValue("e7")

        await replay()

        expect({
          screen: await cachedReactions(),
          errors: errorToast.mock.calls,
          queued: await queuedOperations(),
        }).toEqual({ screen: {}, errors: [["Couldn't add that reaction."]], queued: [] })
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

    it("should show an add without a shortcode once the server answers with its stored key, and only that", async () => {
      await db.events.put(cachedMessage({}))
      const add = vi.spyOn(messagesApi, "addReaction").mockRejectedValueOnce(new TypeError("Failed to fetch"))
      const reactions = setup()
      await act(() => reactions.current.addReaction("🦄"))
      const beforeReplay = await cachedReactions()
      add.mockResolvedValue(answer({ emoji: ":unicorn:", userId: "usr_me", sequence: "3" }))

      await replay()

      expect({ beforeReplay, afterReplay: await cachedReactions(), queued: await queuedOperations() }).toEqual({
        beforeReplay: {},
        afterReplay: { ":unicorn:": ["usr_me"] },
        queued: [],
      })
    })

    it("should undo a queued add and say so when the server refuses its replay", async () => {
      await db.events.put(cachedMessage({}))
      const add = vi.spyOn(messagesApi, "addReaction").mockRejectedValueOnce(new TypeError("Failed to fetch"))
      const reactions = setup()
      await act(() => reactions.current.addReaction("👍"))
      add.mockRejectedValue(new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused"))
      const errorToast = vi.spyOn(toast, "error").mockReturnValue("e4")

      await replay()

      expect({
        reactions: await cachedReactions(),
        errors: errorToast.mock.calls,
        queued: await queuedOperations(),
      }).toEqual({ reactions: {}, errors: [["Couldn't add that reaction."]], queued: [] })
    })

    it("should show a queued add on a message held only in the conversation's copy, and undo it there when refused", async () => {
      await seedConversationMessages("ws_1", "conv_1", [
        {
          id: "msg_1",
          streamId,
          authorId: "usr_author",
          authorType: "user",
          contentMarkdown: "hi",
          reactions: {},
          attachments: [],
          linkPreviews: [],
          createdAt: "2026-12-01T10:00:00.000Z",
          editedAt: null,
        },
      ])
      const add = vi.spyOn(messagesApi, "addReaction").mockRejectedValueOnce(new TypeError("Failed to fetch"))
      const reactions = setup()
      const conversationReactions = async () => (await db.conversationMessages.get(["ws_1", "msg_1"]))?.reactions

      await act(() => reactions.current.addReaction("👍"))
      const shown = await conversationReactions()
      add.mockRejectedValue(new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused"))
      vi.spyOn(toast, "error").mockReturnValue("e6")
      await replay()

      expect({ shown, afterRefusal: await conversationReactions() }).toEqual({
        shown: { ":thumbsup:": ["usr_me"] },
        afterRefusal: {},
      })
    })

    it("should show a queued add on the message's row in the thread it moved to, and undo it there when refused", async () => {
      await db.events.put(cachedMessage({}))
      const add = vi.spyOn(messagesApi, "addReaction").mockRejectedValueOnce(new TypeError("Failed to fetch"))
      const reactions = setup()
      await act(() => reactions.current.addReaction("👍"))
      const thread = `${streamId}_thread`
      const source = bootstrapWith({})
      const movedReactions = async () =>
        ((await db.events.get(["ws_1", "evt_moved"]))?.payload as { reactions?: Record<string, string[]> }).reactions

      await applyStreamBootstrap("ws_1", thread, {
        ...source,
        stream: { ...source.stream, id: thread },
        events: source.events.map((event) => ({ ...event, id: "evt_moved", streamId: thread })),
      })
      const shown = await movedReactions()
      add.mockRejectedValue(new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused"))
      vi.spyOn(toast, "error").mockReturnValue("e7")
      await replay()

      expect({ shown, afterRefusal: await movedReactions() }).toEqual({
        shown: { ":thumbsup:": ["usr_me"] },
        afterRefusal: {},
      })
    })

    it("should drop a refused reaction queued by an older build without the undo fields", async () => {
      await db.events.put(cachedMessage({ ":thumbsup:": ["usr_other"] }))
      await enqueueOperation("ws_1", "add_reaction", { messageId: "msg_1", emoji: "👍" })
      vi.spyOn(messagesApi, "addReaction").mockRejectedValue(
        new ApiError(403, StreamConnectionErrorCodes.WRITE_REFUSED, "Refused")
      )
      const errorToast = vi.spyOn(toast, "error").mockReturnValue("e5")

      await expect(replay()).resolves.toBeNull()

      expect({
        reactions: await cachedReactions(),
        errors: errorToast.mock.calls,
        queued: await queuedOperations(),
      }).toEqual({ reactions: { ":thumbsup:": ["usr_other"] }, errors: [["Couldn't add that reaction."]], queued: [] })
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

  it("should keep a reaction removed when the add's answer arrives after its own event and the removal", async () => {
    await db.events.put(cachedMessage({}))
    const wave = { emoji: ":wave:", userId: "usr_me" }
    let answerAdd: (answer: ReactionAnswer) => void = () => {}
    vi.spyOn(messagesApi, "addReaction").mockReturnValue(new Promise((resolve) => (answerAdd = resolve)))
    vi.spyOn(messagesApi, "removeReaction").mockResolvedValue(answer({ ...wave, sequence: "3" }))
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())
    const reactions = setup()

    let adding: Promise<void> = Promise.resolve()
    act(() => {
      adding = reactions.current.addReaction("👋")
    })
    await emit("reaction:added", reactionEvent({ ...wave, sequence: "2" }))
    const afterAddEvent = await cachedReactions()
    await act(() => reactions.current.removeReaction("👋"))
    const afterRemoveAnswer = await cachedReactions()
    await emit("reaction:removed", reactionEvent({ ...wave, sequence: "3" }))
    const afterRemoveEvent = await cachedReactions()
    await act(async () => {
      answerAdd(answer({ ...wave, sequence: "2" }))
      await adding
    })
    cleanup()

    expect({ afterAddEvent, afterRemoveAnswer, afterRemoveEvent, afterLateAddAnswer: await cachedReactions() }).toEqual(
      {
        afterAddEvent: { ":wave:": ["usr_me"] },
        afterRemoveAnswer: {},
        afterRemoveEvent: {},
        afterLateAddAnswer: {},
      }
    )
  })

  it("should apply an event without a sequence and ignore an answer without one", async () => {
    await db.events.put(cachedMessage({}))
    vi.spyOn(messagesApi, "addReaction").mockResolvedValue(answer({ emoji: ":wave:", userId: "usr_me" }))
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())
    const reactions = setup()

    await act(() => reactions.current.addReaction("👋"))
    const afterUnsequencedAnswer = await cachedReactions()
    await emit("reaction:added", reactionEvent({ emoji: ":tada:", userId: "usr_other" }))
    cleanup()

    expect({ afterUnsequencedAnswer, afterUnsequencedEvent: await cachedReactions() }).toEqual({
      afterUnsequencedAnswer: {},
      afterUnsequencedEvent: { ":tada:": ["usr_other"] },
    })
  })

  it("should resolve and log when writing the answer locally fails", async () => {
    await db.events.put(cachedMessage({}))
    const failure = new Error("idb write failed")
    vi.spyOn(db.events, "where").mockImplementation(() => {
      throw failure
    })
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})

    await expect(
      applyReactionAnswer("ws_1", answer({ emoji: ":wave:", userId: "usr_me", sequence: "2" }), "added")
    ).resolves.toBeUndefined()
    expect(logged.mock.calls).toEqual([["[applyReactionAnswer] Writing the reaction answer failed", failure]])
  })

  it("should apply the matching event after writing the answer locally failed", async () => {
    await db.events.put(cachedMessage({}))
    vi.spyOn(db.events, "where").mockImplementationOnce(() => {
      throw new Error("idb write failed")
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())

    await applyReactionAnswer("ws_1", answer({ emoji: ":wave:", userId: "usr_me", sequence: "2" }), "added")
    const afterFailedAnswer = await cachedReactions()
    await emit("reaction:added", reactionEvent({ emoji: ":wave:", userId: "usr_me", sequence: "2" }))
    cleanup()

    expect({ afterFailedAnswer, afterEvent: await cachedReactions() }).toEqual({
      afterFailedAnswer: {},
      afterEvent: { ":wave:": ["usr_me"] },
    })
  })
})
