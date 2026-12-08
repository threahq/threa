import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { SyncEngine, CATCHUP_COLLAPSE_THRESHOLD } from "./sync-engine"
import { toCachedStreamBootstrap } from "./stream-sync"
import { isApplyWindowOpen, resetApplyWindow, subscribeApplyWindow } from "@/stores/apply-window"
import { resetAgentActivityStore } from "@/stores/agent-activity-store"
import { markInitialRevealComplete, resetRevealGate } from "./reveal-gate"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { streamKeys } from "@/hooks/use-streams"
import { conversationKeys } from "@/hooks/use-conversations"
import { db, getActiveDb, setActiveDb, ThreaDatabase } from "@/db/database"
import { bumpAccountGeneration } from "@/db/event-writes"
import { SyncLogCursor } from "./sync-log-cursor"
import {
  DEFAULT_SIDEBAR_CONFIG,
  type WorkspaceBootstrap,
  type StreamBootstrap,
  type SyncCatchUpResponse,
} from "@threahq/types"

import {
  MockSocket,
  asSocket,
  deferred,
  makeWorkspaceBootstrap,
  makeStreamBootstrap,
  makeDeps,
} from "@/test/fixtures/sync-engine"

async function primeConnectedEngine(engine: SyncEngine, socket: MockSocket): Promise<void> {
  await engine.onConnect(asSocket(socket))
}

/**
 * Seed the full set of IDB rows the coordinated-loading gate requires to reveal
 * from cache: the workspace row plus the unread / metadata / sidebar singletons.
 * Mirrors `workspaceDataReady` in coordinated-loading-context.tsx so the engine's
 * write-deferral check sees a complete cache.
 */
async function seedRevealableWorkspace(workspaceId: string): Promise<void> {
  const now = new Date().toISOString()
  const cachedAt = Date.now()
  await Promise.all([
    db.workspaces.put({
      id: workspaceId,
      name: "Cached",
      slug: "cached",
      createdAt: now,
      updatedAt: now,
      _cachedAt: cachedAt,
    }),
    db.unreadState.put({
      id: workspaceId,
      workspaceId,
      unreadCounts: {},
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: cachedAt,
    }),
    db.workspaceMetadata.put({
      id: workspaceId,
      workspaceId,
      emojis: [],
      emojiWeights: {},
      commands: [],
      _cachedAt: cachedAt,
    }),
    db.sidebarConfigs.put({ id: workspaceId, workspaceId, config: DEFAULT_SIDEBAR_CONFIG, _cachedAt: cachedAt }),
  ])
}

/** Lets the first cursor load finish, then holds connection setup behind `gate`. */
function holdCursorLoad(gate?: Promise<void>) {
  const load = SyncLogCursor.prototype.load
  return vi.spyOn(SyncLogCursor.prototype, "load").mockImplementationOnce(async function (this: SyncLogCursor) {
    await load.call(this)
    if (gate) await gate
  })
}

describe("SyncEngine connection setup", () => {
  it.each([
    ["cursor", "same-socket reconnect"],
    ["snapshot", "account change"],
  ])("should fence setup after %s waiting is retired by %s", async (boundary, change) => {
    const deps = {
      ...makeDeps(),
      syncService: { catchUp: vi.fn(async () => ({ entries: [], head: "10" })) },
      draftsService: { list: vi.fn(async () => ({ drafts: [] })), upsert: vi.fn(), resolve: vi.fn(), delete: vi.fn() },
    }
    const held = deferred<void>()
    const snapshot = { ...makeWorkspaceBootstrap(), syncHead: "10" }
    deps.workspaceService.bootstrap.mockImplementation(async () => {
      if (boundary === "snapshot") await held.promise
      return snapshot
    })
    const spy = holdCursorLoad(boundary === "cursor" ? held.promise : undefined)
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    const older = engine.onConnect(asSocket(socket))
    let newer: Promise<void> | undefined
    try {
      if (boundary === "snapshot")
        await vi.waitFor(() => expect(deps.workspaceService.bootstrap).toHaveBeenCalledOnce())
      if (change === "destroy") engine.destroy()
      else if (change === "account change") bumpAccountGeneration()
      else {
        socket.connected = false
        engine.onDisconnect()
        if (change === "same-socket reconnect") {
          socket.connected = true
          newer = engine.onConnect(asSocket(socket))
        }
      }
      held.resolve()
      await Promise.all([older, newer])
      if (newer) {
        await vi.waitFor(() => expect(deps.draftsService.list).toHaveBeenCalledExactlyOnceWith("ws_1"))
        socket.trigger("workspace_user:added", {
          workspaceId: "ws_1",
          syncId: "11",
          user: { id: "user_latest_connection", workspaceId: "ws_1", name: "Latest" },
        })
        await vi.waitFor(async () =>
          expect(await db.workspaceUsers.get(["ws_1", "user_latest_connection"])).toMatchObject({ name: "Latest" })
        )
      } else {
        expect(deps.draftsService.list).not.toHaveBeenCalled()
      }
    } finally {
      held.resolve()
      await Promise.all([older, newer])
      spy.mockRestore()
      engine.destroy()
    }
  })

  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([db.workspaces.clear(), db.syncCursors.clear(), db.workspaceUsers.clear(), db.streams.clear()])
  })
})

describe("SyncEngine.handlePageResume", () => {
  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([
      db.workspaces.clear(),
      db.workspaceUsers.clear(),
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.dmPeers.clear(),
      db.personas.clear(),
      db.bots.clear(),
      db.unreadState.clear(),
      db.userPreferences.clear(),
      db.workspaceMetadata.clear(),
      db.sidebarConfigs.clear(),
      db.events.clear(),
      db.pendingMessages.clear(),
    ])
  })

  it("refreshes after a successful ping", async () => {
    const engine = new SyncEngine(makeDeps())
    const socket = new MockSocket()
    socket.ackBehavior = "immediate"
    await primeConnectedEngine(engine, socket)

    const refreshSpy = vi.spyOn(engine, "refreshAfterConnectivityResume").mockResolvedValue()

    await engine.handlePageResume()

    expect(refreshSpy).toHaveBeenCalledTimes(1)
    expect(socket.disconnectCalls).toBe(0)
    expect(socket.connectCalls).toBe(0)
  })

  it("force-reconnects after a failed ping and skips refresh", async () => {
    const engine = new SyncEngine(makeDeps())
    const socket = new MockSocket()
    socket.ackBehavior = "never"
    await primeConnectedEngine(engine, socket)

    const refreshSpy = vi.spyOn(engine, "refreshAfterConnectivityResume").mockResolvedValue()

    // Use a short timeout inside pingSocket via module constant default (3000) — but
    // the test uses real timers and we don't want to wait 3s. Trigger a disconnect
    // event instead so pingSocket settles immediately with `false`.
    const resumePromise = engine.handlePageResume()
    // Let the ping emit happen in the microtask queue
    await Promise.resolve()
    socket.trigger("disconnect", "transport close")

    await resumePromise

    expect(refreshSpy).not.toHaveBeenCalled()
    expect(socket.disconnectCalls).toBe(1)
    expect(socket.connectCalls).toBe(1)
  })

  it("refreshes the current stream when navigating to it in an already-connected app", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    deps.streamService.bootstrap.mockClear()
    deps.queryClient.setQueryData(
      ["streams", "bootstrap", "ws_1", "stream_1"],
      toCachedStreamBootstrap(makeStreamBootstrap("stream_1", "1"))
    )
    await db.events.put({
      id: "evt_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      sequence: "1",
      eventType: "message_created",
      payload: {
        messageId: "msg_1",
        contentMarkdown: "old",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _sequenceNum: 1,
      _cachedAt: Date.now(),
    })

    engine.setCurrentStreamId("stream_1")
    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_1", { after: "1" })
      expect(deps.queryClient.getQueryData(["streams", "bootstrap", "ws_1", "stream_1"])).toMatchObject({
        latestSequence: "2",
      })
    })

    expect(await db.events.get(["ws_1", "evt_2"])).toBeTruthy()
  })

  it("merges navigation refresh results against concurrent query cache updates", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    let resolveBootstrap: (bootstrap: StreamBootstrap) => void = () => {}
    const bootstrapPromise = new Promise<StreamBootstrap>((resolve) => {
      resolveBootstrap = resolve
    })

    deps.streamService.bootstrap.mockClear()
    deps.streamService.bootstrap.mockImplementationOnce(() => bootstrapPromise)
    deps.queryClient.setQueryData(
      ["streams", "bootstrap", "ws_1", "stream_1"],
      toCachedStreamBootstrap(makeStreamBootstrap("stream_1", "1"))
    )
    await db.events.put({
      id: "evt_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      sequence: "1",
      eventType: "message_created",
      payload: {
        messageId: "msg_1",
        contentMarkdown: "old",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _sequenceNum: 1,
      _cachedAt: Date.now(),
    })

    engine.setCurrentStreamId("stream_1")
    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_1", { after: "1" })
    })

    const concurrentBootstrap = toCachedStreamBootstrap(makeStreamBootstrap("stream_1", "3"))
    deps.queryClient.setQueryData(["streams", "bootstrap", "ws_1", "stream_1"], concurrentBootstrap)

    resolveBootstrap(makeStreamBootstrap("stream_1", "2"))
    await vi.waitFor(() => {
      const cached = deps.queryClient.getQueryData<StreamBootstrap>(["streams", "bootstrap", "ws_1", "stream_1"])
      expect(cached?.latestSequence).toBe("3")
      expect(cached?.events.map((event) => event.id)).toEqual(["evt_2", "evt_3"])
    })
  })

  it("joins every member-stream room after a successful bootstrap", async () => {
    const deps = makeDeps()
    const bootstrap = makeWorkspaceBootstrap()
    bootstrap.streamMemberships = [
      {
        streamId: "stream_7",
        memberId: "user_1",
        notificationLevel: null,
        joinedAt: new Date().toISOString(),
      },
    ]
    deps.workspaceService.bootstrap.mockResolvedValueOnce(bootstrap)
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()

    await engine.onConnect(asSocket(socket))

    await vi.waitFor(() => {
      const joinedRooms = socket.emittedEvents.filter((event) => event.event === "join").map((event) => event.args[0])
      expect(joinedRooms).toContain("ws:ws_1:stream:stream_7")
    })
  })

  it("fetches immediately on the first warm connect but holds the IDB write until the cached reveal paints", async () => {
    // Online-slower-than-offline regression: the network fetch must run right
    // away, but applyWorkspaceBootstrap's IndexedDB write has to wait for the
    // cached reveal so it doesn't starve the reveal's reads.
    await seedRevealableWorkspace("ws_1")

    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    socket.ackBehavior = "immediate"

    // Don't await — the write is parked behind the reveal until we signal it.
    const connectPromise = engine.onConnect(asSocket(socket))

    // The fetch fires immediately, in parallel with the (not-yet-signalled) reveal.
    await vi.waitFor(() => {
      expect(deps.workspaceService.bootstrap).toHaveBeenCalledTimes(1)
    })
    // ...but the bootstrap has not been committed to the query cache yet.
    expect(deps.queryClient.getQueryData(workspaceKeys.bootstrap("ws_1"))).toBeUndefined()

    // Cached content painted → the write is released.
    markInitialRevealComplete("ws_1")
    await connectPromise

    expect(deps.queryClient.getQueryData(workspaceKeys.bootstrap("ws_1"))).toBeDefined()
  })
})

describe("SyncEngine reconnect catch-up cursor (INV-53 gap safety)", () => {
  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([db.workspaces.clear(), db.events.clear(), db.streams.clear(), db.streamMemberships.clear()])
  })

  async function seedEvent(streamId: string, sequence: number): Promise<void> {
    await db.events.put({
      id: `evt_${sequence}`,
      workspaceId: "ws_1",
      streamId,
      sequence: String(sequence),
      eventType: "message_created",
      payload: {
        messageId: `msg_${sequence}`,
        contentMarkdown: "old",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _sequenceNum: sequence,
      _cachedAt: Date.now(),
    })
  }

  it("reads the reconnect catch-up cursor before re-joining the stream room", async () => {
    // A live message can land the moment the room is re-joined — before the
    // catch-up fetch runs. Reading the cursor after the join lets that message
    // advance it past the disconnect gap, permanently skipping everything
    // missed while offline. The cursor must reflect the pre-join tail.
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    await seedEvent("stream_1", 1)
    engine.setVisibleStreamIds(["stream_1"])
    deps.streamService.bootstrap.mockClear()

    // Live event arrives through the freshly-joined room, mid-reconnect.
    socket.joinInterceptor = async (room) => {
      if (room === "ws:ws_1:stream:stream_1") {
        await seedEvent("stream_1", 3)
      }
    }

    await engine.onConnect(asSocket(socket)) // second connect → reconnect

    expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_1", {
      after: "1",
      signal: expect.any(AbortSignal),
    })
  })

  it("reads the navigation refresh cursor before the room join can deliver live events", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    deps.streamService.bootstrap.mockClear()
    deps.queryClient.setQueryData(
      ["streams", "bootstrap", "ws_1", "stream_1"],
      toCachedStreamBootstrap(makeStreamBootstrap("stream_1", "1"))
    )
    await seedEvent("stream_1", 1)

    socket.joinInterceptor = async (room) => {
      if (room === "ws:ws_1:stream:stream_1") {
        await seedEvent("stream_1", 3)
      }
    }

    engine.setCurrentStreamId("stream_1")

    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_1", { after: "1" })
    })
  })
})

describe("SyncEngine HTTP-first warm fetch", () => {
  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([db.workspaces.clear(), db.events.clear(), db.streams.clear(), db.streamMemberships.clear()])
  })

  async function seedEvent(streamId: string, sequence: number): Promise<void> {
    await db.events.put({
      id: `evt_${sequence}`,
      workspaceId: "ws_1",
      streamId,
      sequence: String(sequence),
      eventType: "message_created",
      payload: {
        messageId: `msg_${sequence}`,
        contentMarkdown: "old",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _sequenceNum: sequence,
      _cachedAt: Date.now(),
    })
  }

  it("warms a persisted route stream over HTTP while the socket transport is disconnected", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    await seedEvent("stream_1", 1)
    deps.streamService.bootstrap.mockClear()
    const joinsBefore = socket.emittedEvents.filter((event) => event.event === "join").length
    socket.connected = false
    engine.onDisconnect()

    engine.setCurrentStreamId("stream_1")

    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_1", { after: "1" })
    })
    // The delta is applied to IDB so the open timeline fills in immediately…
    await vi.waitFor(async () => {
      expect(await db.events.get(["ws_1", "evt_2"])).toBeTruthy()
    })
    // …but no room join happened: the warm fetch is display-only, and the
    // reconnect path still owns subscription + cursor discipline.
    expect(socket.emittedEvents.filter((event) => event.event === "join").length).toBe(joinsBefore)
  })

  it("never seeds the bootstrap query cache — an append delta must not become the stream's window", async () => {
    // Regression guard (caught in pre-PR review): with staleTime Infinity and
    // all refetch triggers off, a seeded entry permanently suppresses the
    // query layer's full-window fetch — and an append-mode delta as the entry
    // truncates the display floor to the delta. Warm fetches merge into an
    // existing entry only, mirroring backfillStreamGap.
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    await seedEvent("stream_1", 1)
    deps.streamService.bootstrap.mockClear()
    socket.connected = false
    engine.onDisconnect()

    engine.setCurrentStreamId("stream_1")
    await vi.waitFor(async () => {
      expect(await db.events.get(["ws_1", "evt_2"])).toBeTruthy()
    })

    expect(deps.queryClient.getQueryData(["streams", "bootstrap", "ws_1", "stream_1"])).toBeUndefined()
  })
})

describe("SyncEngine.setBoardStreamIds", () => {
  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([db.workspaces.clear(), db.events.clear(), db.streams.clear(), db.streamMemberships.clear()])
  })

  it("catches up + bootstraps a board card stream that isn't already subscribed", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)
    deps.streamService.bootstrap.mockClear()

    engine.setBoardStreamIds(["thread_1"])

    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "thread_1", { signal: expect.any(AbortSignal) })
    })
  })

  it("skips a stream already subscribed (member / currently open) — no duplicate bootstrap", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    engine.setCurrentStreamId("stream_open")
    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_open", undefined)
    })
    deps.streamService.bootstrap.mockClear()

    engine.setBoardStreamIds(["stream_open"])

    // Give any errant async sync a chance to fire before asserting it didn't —
    // the persisted-window probe is an IDB read, so a microtask isn't enough.
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(deps.streamService.bootstrap).not.toHaveBeenCalled()
  })

  it("backfills a member stream whose room was joined at bootstrap but whose history was never synced (fresh device)", async () => {
    const deps = makeDeps()
    const now = new Date().toISOString()
    deps.workspaceService.bootstrap.mockResolvedValue({
      ...makeWorkspaceBootstrap(),
      streamMemberships: [
        {
          streamId: "stream_member",
          memberId: "user_1",
          notificationLevel: null,
          joinedAt: now,
        },
      ],
    })
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)
    // Bootstrap joined the member room but fetched no history for it — the
    // fresh-device state where the board card's rail would stay empty.
    expect(deps.streamService.bootstrap).not.toHaveBeenCalledWith("ws_1", "stream_member", undefined)

    engine.setBoardStreamIds(["stream_member"])

    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_member", {
        signal: expect.any(AbortSignal),
      })
    })
  })

  it("re-asserts board streams on reconnect so their cards stay live across a drop", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)

    engine.setBoardStreamIds(["thread_live"])
    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "thread_live", {
        signal: expect.any(AbortSignal),
      })
    })
    deps.streamService.bootstrap.mockClear()

    await engine.onConnect(asSocket(socket)) // reconnect wipes + re-subscribes

    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap.mock.calls.some((call) => call[1] === "thread_live")).toBe(true)
    })
  })
})

describe("SyncEngine.warmStreams", () => {
  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([db.workspaces.clear(), db.events.clear(), db.streams.clear(), db.streamMemberships.clear()])
  })

  function memberBootstrap(deps: ReturnType<typeof makeDeps>, streamId: string) {
    deps.workspaceService.bootstrap.mockResolvedValue({
      ...makeWorkspaceBootstrap(),
      streamMemberships: [
        { streamId, memberId: "user_1", notificationLevel: null, joinedAt: new Date().toISOString() },
      ],
    })
  }

  async function persistMessage(streamId: string, sequence: number) {
    await db.events.put({
      id: `evt_${streamId}_${sequence}`,
      workspaceId: "ws_1",
      streamId,
      sequence: String(sequence),
      eventType: "message_created",
      payload: { messageId: `msg_${streamId}_${sequence}`, contentMarkdown: "earlier load" },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _sequenceNum: sequence,
      _cachedAt: Date.now(),
    })
  }

  it("should refresh a warm stream once per connect and again after a reconnect", async () => {
    const deps = makeDeps()
    memberBootstrap(deps, "stream_member")
    await persistMessage("stream_member", 3)
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)
    const warmCalls = () => deps.streamService.previewHistory.mock.calls

    engine.warmStreams(["stream_member"])
    await vi.waitFor(() => expect(warmCalls()).toHaveLength(1))

    engine.warmStreams(["stream_member"])
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(warmCalls()).toHaveLength(1)

    await engine.onConnect(asSocket(socket))
    await vi.waitFor(() => expect(warmCalls()).toHaveLength(2))
  })
})

describe("SyncEngine.backfillStreamGap", () => {
  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([db.workspaces.clear(), db.events.clear(), db.streams.clear(), db.streamMemberships.clear()])
  })

  it("queues a distinct gap reported mid-flight and backfills it after the active one settles", async () => {
    // A second gap with a different cursor may cover events that committed
    // after the in-flight fetch's server read — dropping it would leave the
    // hole until the next reconnect. It must chain one follow-up fetch.
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await primeConnectedEngine(engine, socket)
    deps.streamService.bootstrap.mockClear()

    let resolveFirst: (bootstrap: StreamBootstrap) => void = () => {}
    deps.streamService.bootstrap.mockImplementationOnce(
      () =>
        new Promise<StreamBootstrap>((resolve) => {
          resolveFirst = resolve
        })
    )

    const first = engine.backfillStreamGap("stream_1", "1")
    // Distinct gap arrives while the first backfill is in flight.
    void engine.backfillStreamGap("stream_1", "3")

    resolveFirst(makeStreamBootstrap("stream_1", "2"))
    await first

    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledTimes(2)
      expect(deps.streamService.bootstrap).toHaveBeenNthCalledWith(1, "ws_1", "stream_1", { after: "1" })
      expect(deps.streamService.bootstrap).toHaveBeenNthCalledWith(2, "ws_1", "stream_1", { after: "3" })
    })
  })

  it("backfills when a live socket event skips past the cached tail (end to end)", async () => {
    const deps = makeDeps()
    const workspaceBootstrap = makeWorkspaceBootstrap()
    workspaceBootstrap.streamMemberships = [
      {
        streamId: "stream_7",
        memberId: "user_1",
        notificationLevel: null,
        joinedAt: new Date().toISOString(),
      },
    ]
    deps.workspaceService.bootstrap.mockResolvedValueOnce(workspaceBootstrap)
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()

    await db.events.put({
      id: "evt_1",
      workspaceId: "ws_1",
      streamId: "stream_7",
      sequence: "1",
      eventType: "message_created",
      payload: {
        messageId: "msg_1",
        contentMarkdown: "old",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _sequenceNum: 1,
      _cachedAt: Date.now(),
    })

    await engine.onConnect(asSocket(socket))
    deps.streamService.bootstrap.mockClear()

    // Sequence 2 was missed (e.g. server bounce); 3 arrives live.
    socket.trigger("message:created", {
      workspaceId: "ws_1",
      streamId: "stream_7",
      event: {
        id: "evt_3",
        streamId: "stream_7",
        sequence: "3",
        eventType: "message_created",
        payload: {
          messageId: "msg_3",
          contentMarkdown: "new",
          contentJson: { type: "doc", content: [{ type: "paragraph" }] },
        },
        actorId: "user_2",
        actorType: "user",
        createdAt: new Date().toISOString(),
      },
    })

    await vi.waitFor(() => {
      expect(deps.streamService.bootstrap).toHaveBeenCalledWith("ws_1", "stream_7", { after: "1" })
    })
  })
})

describe("SyncEngine sync cursor (active mode)", () => {
  beforeEach(async () => {
    resetRevealGate()
    resetApplyWindow()
    await Promise.all([
      db.workspaces.clear(),
      db.syncCursors.clear(),
      db.workspaceUsers.clear(),
      db.unreadState.clear(),
      db.streams.clear(),
    ])
  })

  /** Record every open/close transition of the global apply window. */
  function trackApplyWindow(): { transitions: boolean[]; stop: () => void } {
    const transitions: boolean[] = []
    const stop = subscribeApplyWindow(() => transitions.push(isApplyWindowOpen()))
    return { transitions, stop }
  }

  /** `onConnect` awaits the connect bootstrap, which lands its snapshot behind one window. */
  const connectBootstrapWindow = [true, false]

  function makeActiveDeps(catchUp: ReturnType<typeof vi.fn>) {
    return {
      ...makeDeps(),
      syncService: { catchUp: catchUp as (...args: unknown[]) => Promise<SyncCatchUpResponse> },
    }
  }

  function emptyPage(head: string): SyncCatchUpResponse {
    return { entries: [], head }
  }

  function userAddedEntry(syncId: string, userId: string): SyncCatchUpResponse["entries"][number] {
    return {
      syncId,
      eventType: "workspace_user:added",
      payload: { workspaceId: "ws_1", user: { id: userId, workspaceId: "ws_1", name: `User ${userId}` } },
      createdAt: new Date().toISOString(),
    }
  }

  function userAddedLivePayload(syncId: string, userId: string) {
    return {
      workspaceId: "ws_1",
      syncId,
      user: { id: userId, workspaceId: "ws_1", name: `User ${userId}` },
    }
  }

  it("stamps the first-run cursor from the bootstrap's own sync head, without reading head first", async () => {
    // A client-read head and the snapshot are only interchangeable while the
    // snapshot is guaranteed to come off the network. The service worker can
    // answer the bootstrap with a copy captured when the tab last hid, so the
    // head the server stamped INTO the snapshot is the only one known to
    // describe it. Reading head separately first would win `advance`'s
    // monotonic max and mask the real one.
    const order: string[] = []
    const catchUp = vi.fn(async () => {
      order.push("catchUp")
      return emptyPage("42")
    })
    const deps = makeActiveDeps(catchUp)
    deps.workspaceService.bootstrap = vi.fn(async () => {
      order.push("bootstrap")
      return { ...makeWorkspaceBootstrap(), syncHead: "37" }
    })
    const engine = new SyncEngine(deps)

    await engine.onConnect(asSocket(new MockSocket()))

    expect(order[0]).toBe("bootstrap")
    await vi.waitFor(() => expect(engine.getSyncCursor()).toBe("37"))
    // The pre-bootstrap probe is gone: catch-up reads real pages from the
    // stamped position, never an `after: "0", limit: 1` head probe.
    expect(catchUp).not.toHaveBeenCalledWith("ws_1", { after: "0", limit: 1 }, expect.any(AbortSignal))
    engine.destroy()
  })

  it("refuses a snapshot whose sync head is below the local cursor and keeps the cached state", async () => {
    // A snapshot older than the cursor cannot be applied: the cursor never
    // rewinds, so the entries between the two would replay on screen now and
    // the rows they touched would be swept as stale. The cached state stays,
    // the workspace is marked stale, and catch-up resumes from the cursor.
    const now = new Date().toISOString()
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    await db.workspaces.put({
      id: "ws_1",
      name: "Cached",
      slug: "cached",
      createdAt: now,
      updatedAt: now,
      _cachedAt: 1,
    })
    await db.workspaceUsers.put({ id: "user_kept", workspaceId: "ws_1", name: "Kept", _cachedAt: 1 } as never)
    const catchUp = vi.fn(async () => emptyPage("10"))
    const deps = makeActiveDeps(catchUp)
    deps.workspaceService.bootstrap = vi.fn(async () => ({
      ...makeWorkspaceBootstrap(),
      workspace: { ...makeWorkspaceBootstrap().workspace, name: "Older" },
      syncHead: "5",
    }))
    const engine = new SyncEngine(deps)

    await engine.onConnect(asSocket(new MockSocket()))

    expect({
      workspaceName: (await db.workspaces.get("ws_1"))?.name,
      keptUser: (await db.workspaceUsers.get(["ws_1", "user_kept"]))?.id,
      status: deps.syncStatus.get("workspace:ws_1"),
      cursor: engine.getSyncCursor(),
    }).toEqual({ workspaceName: "Cached", keptUser: "user_kept", status: "stale", cursor: "10" })
    await vi.waitFor(() =>
      expect(catchUp).toHaveBeenCalledWith("ws_1", expect.objectContaining({ after: "10" }), expect.any(AbortSignal))
    )
    engine.destroy()
  })

  it("does not strand entries when a cache-served bootstrap is older than the log head", async () => {
    // Regression: the service worker's lock-time bootstrap copy declares an
    // older syncHead than the log's true head. The cursor must land on the
    // SNAPSHOT's head so catch-up replays the entries the snapshot predates —
    // stamping the newer network head here loses them permanently.
    const catchUp = vi.fn(async () => ({
      entries: [userAddedEntry("6", "user_missed")],
      head: "6",
    }))
    const deps = makeActiveDeps(catchUp)
    deps.workspaceService.bootstrap = vi.fn(async () => ({ ...makeWorkspaceBootstrap(), syncHead: "5" }))
    const engine = new SyncEngine(deps)

    await engine.onConnect(asSocket(new MockSocket()))

    await vi.waitFor(() => expect(catchUp).toHaveBeenCalled())
    expect(catchUp).toHaveBeenNthCalledWith(1, "ws_1", expect.objectContaining({ after: "5" }), expect.any(AbortSignal))
    await vi.waitFor(async () => expect(await db.workspaceUsers.get(["ws_1", "user_missed"])).toBeDefined())
    engine.destroy()
  })

  it("applies catch-up entries through the registered live handlers and advances the cursor by applied entries", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi
      .fn()
      .mockResolvedValueOnce({ entries: [userAddedEntry("11", "user_a"), userAddedEntry("12", "user_b")], head: "12" })
      .mockResolvedValue(emptyPage("12"))
    const engine = new SyncEngine(makeActiveDeps(catchUp))

    await engine.onConnect(asSocket(new MockSocket()))

    await vi.waitFor(async () => {
      expect(await db.workspaceUsers.get(["ws_1", "user_a"])).toBeDefined()
      expect(await db.workspaceUsers.get(["ws_1", "user_b"])).toBeDefined()
    })
    expect(engine.getSyncCursor()).toBe("12")
    engine.destroy()
  })

  it("re-bootstraps and jumps the cursor to head when catch-up reports the cursor is below the retention floor", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    // The cursor (10) predates the pruned span, so the log can't heal the gap:
    // catch-up returns requiresBootstrap with no entries instead of a partial
    // page. The connect bootstrap runs first; the fallback fires a second.
    const catchUp = vi.fn().mockResolvedValue({ entries: [], head: "500", requiresBootstrap: true })
    const deps = makeActiveDeps(catchUp)
    const engine = new SyncEngine(deps)

    await engine.onConnect(asSocket(new MockSocket()))

    // The cursor jumps to head — the snapshot is the authority for <= head —
    // and the below-floor catch-up triggered a fresh bootstrap on top of the
    // connect one (so nothing from the pruned span is silently skipped).
    await vi.waitFor(() => expect(engine.getSyncCursor()).toBe("500"))
    await vi.waitFor(() => expect(deps.workspaceService.bootstrap.mock.calls.length).toBeGreaterThanOrEqual(2))
    engine.destroy()
  })

  it("keeps newer live events buffered through a failed recovery retry, then resumes after success", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi.fn().mockResolvedValue({ entries: [], head: "500", requiresBootstrap: true })
    const deps = makeActiveDeps(catchUp)
    let bootstrapCall = 0
    let rejectRecovery: ((reason: Error) => void) | undefined
    deps.workspaceService.bootstrap.mockImplementation(async () => {
      bootstrapCall += 1
      if (bootstrapCall === 1) return { ...makeWorkspaceBootstrap(), syncHead: "10" }
      if (bootstrapCall === 2) {
        return new Promise<WorkspaceBootstrap>((_resolve, reject) => {
          rejectRecovery = reject
        })
      }
      return { ...makeWorkspaceBootstrap(), syncHead: "500" }
    })
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await engine.onConnect(asSocket(socket))
      await vi.waitFor(() => expect(rejectRecovery).toBeDefined())
      socket.trigger("workspace_user:added", userAddedLivePayload("501", "user_buffered"))
      rejectRecovery!(new Error("snapshot failed"))

      await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Sync catch-up failed", expect.anything()))
      expect({
        cursor: engine.getSyncCursor(),
        persistedCursor: (await db.syncCursors.get("ws_1:sync-log"))?.cursor,
        bufferedUser: await db.workspaceUsers.get(["ws_1", "user_buffered"]),
      }).toEqual({ cursor: "10", persistedCursor: "10", bufferedUser: undefined })

      await vi.waitFor(() => expect(engine.getSyncCursor()).toBe("501"), { timeout: 2_000 })
      expect(await db.workspaceUsers.get(["ws_1", "user_buffered"])).toBeDefined()
      expect(deps.workspaceService.bootstrap).toHaveBeenCalledTimes(3)
    } finally {
      errorSpy.mockRestore()
      engine.destroy()
    }
  })

  it("does not acknowledge recovery when a mounted-list refetch fails", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi.fn().mockResolvedValue({ entries: [], head: "500", requiresBootstrap: true })
    const deps = makeActiveDeps(catchUp)
    const refetchSpy = vi.spyOn(deps.queryClient, "refetchQueries").mockRejectedValue(new Error("saved list failed"))
    const engine = new SyncEngine(deps)
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await engine.onConnect(asSocket(new MockSocket()))
      await vi.waitFor(() => expect(deps.workspaceService.bootstrap).toHaveBeenCalledTimes(2))
      expect(engine.getSyncCursor()).toBe("10")

      refetchSpy.mockResolvedValue(undefined)
      await vi.waitFor(() => expect(engine.getSyncCursor()).toBe("500"), { timeout: 2_000 })
      expect(refetchSpy.mock.calls.length).toBeGreaterThan(4)
    } finally {
      errorSpy.mockRestore()
      engine.destroy()
    }
  })

  it("forces a snapshot after gate overflow and resumes newer buffered events", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    let resolveCatchUp: ((value: SyncCatchUpResponse) => void) | undefined
    const catchUp = vi
      .fn()
      .mockImplementationOnce(() => new Promise<SyncCatchUpResponse>((resolve) => (resolveCatchUp = resolve)))
      .mockResolvedValue(emptyPage("500"))
    const deps = makeActiveDeps(catchUp)
    let bootstrapCall = 0
    deps.workspaceService.bootstrap.mockImplementation(async () => ({
      ...makeWorkspaceBootstrap(),
      syncHead: ++bootstrapCall === 1 ? "10" : "500",
    }))
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await engine.onConnect(asSocket(socket))
      await vi.waitFor(() => expect(resolveCatchUp).toBeDefined())
      for (let syncId = 11; syncId <= 2_011; syncId += 1) {
        socket.trigger("workspace_user:added", userAddedLivePayload(String(syncId), `overflow_${syncId}`))
      }
      socket.trigger("workspace_user:added", userAddedLivePayload("5010", "user_after_overflow"))
      resolveCatchUp!(emptyPage("10"))

      await vi.waitFor(async () => expect(await db.workspaceUsers.get(["ws_1", "user_after_overflow"])).toBeDefined(), {
        timeout: 2_000,
      })
      expect(engine.getSyncCursor()).toBe("5010")
      expect(deps.workspaceService.bootstrap).toHaveBeenCalledTimes(2)
    } finally {
      warnSpy.mockRestore()
      engine.destroy()
    }
  })

  it("collapses a large catch-up gap into one full bootstrap instead of replaying entry by entry", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    // A reconnect after a long offline window: the first page comes back at the
    // collapse threshold, so the engine heals the whole workspace with one
    // atomic snapshot (cursor jumps to head, a fresh bootstrap fires) rather than
    // dispatching every missed entry through the live handlers and trickling the
    // sidebar/badges in one by one.
    const bigPage = Array.from({ length: CATCHUP_COLLAPSE_THRESHOLD }, (_, i) =>
      userAddedEntry(String(11 + i), `user_${i}`)
    )
    const catchUp = vi.fn().mockResolvedValue({ entries: bigPage, head: "5000" })
    const deps = makeActiveDeps(catchUp)
    const engine = new SyncEngine(deps)
    const applyWindow = trackApplyWindow()
    const invalidateSpy = vi.spyOn(deps.queryClient, "invalidateQueries")

    await engine.onConnect(asSocket(new MockSocket()))

    await vi.waitFor(() => expect(engine.getSyncCursor()).toBe("5000"))
    await vi.waitFor(() => expect(deps.workspaceService.bootstrap.mock.calls.length).toBeGreaterThanOrEqual(2))
    // The big page's entries were NOT replayed one by one — collapsing skips the
    // per-entry handler dispatch entirely, so no handler IDB write landed.
    expect(await db.workspaceUsers.get(["ws_1", "user_0"])).toBeUndefined()
    // Skipping replay means the replay-healed lists (saved/scheduled/activity,
    // which the bootstrap doesn't re-derive) must be invalidated so an open view
    // refetches instead of sitting stale.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["saved"], refetchType: "none" })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["scheduled"], refetchType: "none" })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["activity"], refetchType: "none" })
    // The board feed is seeded by its own workspace-list query, not the
    // bootstrap, so it heals here too — THIS workspace's filter variants only
    // (the queryClient is shared across workspaces), no per-id keys.
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: conversationKeys.workspaceLists("ws_1"),
      refetchType: "none",
    })
    // …and that prefix really is one: a family rename that unmatched the board
    // feed keys would break here rather than silently invalidating nothing —
    // while another workspace's feed key stays unmatched.
    const wsPrefix = conversationKeys.workspaceLists("ws_1")
    const oneWorkspaceList = conversationKeys.workspaceList("ws_1", {})
    expect(oneWorkspaceList.length).toBeGreaterThan(wsPrefix.length)
    expect(oneWorkspaceList.slice(0, wsPrefix.length)).toEqual([...wsPrefix])
    expect(conversationKeys.workspaceList("ws_2", {}).slice(0, wsPrefix.length)).not.toEqual([...wsPrefix])
    // Collapsing opens no window of its own: the heal snapshot fetches with the
    // window released and lands behind the bootstrap's own, one open and close.
    applyWindow.stop()
    expect(applyWindow.transitions).toEqual([...connectBootstrapWindow, true, false])
    expect(isApplyWindowOpen()).toBe(false)
    engine.destroy()
  })

  it("keeps the cursor at the last applied entry when the collapse bootstrap fails", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const bigPage = Array.from({ length: CATCHUP_COLLAPSE_THRESHOLD }, (_, i) =>
      userAddedEntry(String(11 + i), `user_${i}`)
    )
    const catchUp = vi.fn().mockResolvedValue({ entries: bigPage, head: "5000" })
    const deps = makeActiveDeps(catchUp)
    const bootstrap = deps.workspaceService.bootstrap
    let calls = 0
    deps.workspaceService.bootstrap = vi.fn(async (...args: Parameters<typeof bootstrap>) => {
      calls += 1
      if (calls === 1) return bootstrap(...args)
      throw new Error("snapshot fetch failed")
    })
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const engine = new SyncEngine(deps)
    try {
      await engine.onConnect(asSocket(new MockSocket()))

      await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Sync catch-up failed", expect.anything()))
      // Advancing to head before the snapshot landed would leave a cursor above
      // state the app never received, and advance never rewinds. Staying at 10
      // lets the next heartbeat retry the collapse.
      expect(engine.getSyncCursor()).toBe("10")
      expect(isApplyWindowOpen()).toBe(false)
    } finally {
      errorSpy.mockRestore()
      engine.destroy()
    }
  })

  it("fails the run and stops advancing when a replayed entry's handler rejects", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi
      .fn()
      .mockResolvedValueOnce({ entries: [userAddedEntry("11", "user_c"), userAddedEntry("12", "user_d")], head: "12" })
      .mockResolvedValue(emptyPage("12"))
    const deps = makeActiveDeps(catchUp)
    const engine = new SyncEngine(deps)
    // A hook-mounted handler whose write fails on the second entry: the first
    // entry's cursor advance sticks, the second does not, and the run reports
    // the failure instead of skipping the entry and moving on.
    engine.getLiveEventSource()!.on("workspace_user:added", async (payload: { user: { id: string } }) => {
      if (payload.user.id === "user_d") throw new Error("write failed")
    })
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await engine.onConnect(asSocket(new MockSocket()))

      await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Sync catch-up failed", expect.anything()))
      expect(engine.getSyncCursor()).toBe("11")
      expect(await db.workspaceUsers.get(["ws_1", "user_c"])).toBeDefined()
      expect(isApplyWindowOpen()).toBe(false)
    } finally {
      errorSpy.mockRestore()
      engine.destroy()
    }
  })

  it("buffers live events while catch-up runs and splices those above the catch-up position afterwards", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    let resolveFirstPage: ((value: SyncCatchUpResponse) => void) | undefined
    const catchUp = vi
      .fn()
      .mockImplementationOnce(() => new Promise<SyncCatchUpResponse>((resolve) => (resolveFirstPage = resolve)))
      .mockResolvedValue(emptyPage("11"))
    const engine = new SyncEngine(makeActiveDeps(catchUp))
    const socket = new MockSocket()

    await engine.onConnect(asSocket(socket))
    await vi.waitFor(() => expect(resolveFirstPage).toBeDefined())

    // Lands while catch-up pages: buffered, not applied.
    socket.trigger("workspace_user:added", userAddedLivePayload("12", "user_live"))
    expect(await db.workspaceUsers.get(["ws_1", "user_live"])).toBeUndefined()

    resolveFirstPage!({ entries: [userAddedEntry("11", "user_log")], head: "11" })

    await vi.waitFor(async () => {
      expect(await db.workspaceUsers.get(["ws_1", "user_log"])).toBeDefined()
      expect(await db.workspaceUsers.get(["ws_1", "user_live"])).toBeDefined()
    })
    expect(engine.getSyncCursor()).toBe("12")
    engine.destroy()
  })

  /** Active deps whose bootstrap carries counter baselines for stream_x:
   *  5 messages, 1 unread (implied read position 4), 1 activity, plus a
   *  membership so the live handlers' IDB writes pass the member check. */
  function makeCounterDeps(catchUp: ReturnType<typeof vi.fn>) {
    const deps = makeActiveDeps(catchUp)
    deps.workspaceService.bootstrap = vi.fn(async () => ({
      ...makeWorkspaceBootstrap(),
      streamMemberships: [
        {
          streamId: "stream_x",
          memberId: "member_1",
          notificationLevel: null,
          joinedAt: new Date().toISOString(),
        },
      ],
      unreadCounts: { stream_x: 1 },
      mentionCounts: { stream_x: 0 },
      activityCounts: { stream_x: 1 },
      unreadActivityCount: 1,
      messageCounts: { stream_x: 5 },
    }))
    return deps
  }

  function streamActivityEntry(
    syncId: string,
    messageOrdinal: number,
    content = "hi"
  ): SyncCatchUpResponse["entries"][number] {
    return {
      syncId,
      eventType: "stream:activity",
      payload: {
        workspaceId: "ws_1",
        streamId: "stream_x",
        authorId: "member_other",
        sequence: String(messageOrdinal),
        messageOrdinal,
        lastMessagePreview: {
          authorId: "member_other",
          authorType: "user",
          content,
          createdAt: new Date().toISOString(),
        },
      },
      createdAt: new Date().toISOString(),
    }
  }

  it("applies absolute counter entries from the log without double-counting the bootstrap snapshot", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi
      .fn()
      // Entry 11 (ordinal 5) is already reflected in the snapshot — the safe
      // duplicate side of read-before-stamp; entry 12 (ordinal 6) is new.
      .mockResolvedValueOnce({ entries: [streamActivityEntry("11", 5), streamActivityEntry("12", 6)], head: "12" })
      .mockResolvedValue(emptyPage("12"))
    const engine = new SyncEngine(makeCounterDeps(catchUp))

    await engine.onConnect(asSocket(new MockSocket()))

    await vi.waitFor(async () => {
      const unread = await db.unreadState.get("ws_1")
      expect(unread?.unreadCounts["stream_x"]).toBe(2)
      expect(unread?.latestOrdinals?.["stream_x"]).toBe(6)
    })
    expect(engine.getSyncCursor()).toBe("12")
    engine.destroy()
  })

  it("resumes the gate (drains the buffer) even when the batch flush throws", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    let resolveFirstPage: ((value: SyncCatchUpResponse) => void) | undefined
    const catchUp = vi
      .fn()
      .mockImplementationOnce(() => new Promise<SyncCatchUpResponse>((resolve) => (resolveFirstPage = resolve)))
      .mockResolvedValue(emptyPage("11"))
    const deps = makeCounterDeps(catchUp)
    // The forceFull reseed re-fetches the authoritative server snapshot. By the
    // time it runs, the buffered user (added at syncId 12) already exists
    // server-side, so the real snapshot carries it and its stale-entity cleanup
    // keeps the row the buffer drain wrote. Model that here: an empty pre-add
    // snapshot would instead let cleanup race the drain and delete user_resumed.
    const snapshotBootstrap = deps.workspaceService.bootstrap
    let bootstrapCalls = 0
    deps.workspaceService.bootstrap = vi.fn(async () => {
      const snapshot = await snapshotBootstrap()
      bootstrapCalls += 1
      if (bootstrapCalls === 1) return snapshot
      return {
        ...snapshot,
        users: [
          ...snapshot.users,
          userAddedLivePayload("12", "user_resumed").user as WorkspaceBootstrap["users"][number],
        ],
      }
    })
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    // Force the flush's preview write to reject → the whole flush rejects.
    const updateSpy = vi.spyOn(db.streams, "update").mockRejectedValue(new Error("idb boom"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    await engine.onConnect(asSocket(socket))
    await vi.waitFor(() => expect(resolveFirstPage).toBeDefined())

    // A live event buffered during the pause must still be drained once catch-up
    // resumes the gate — even though the flush below throws.
    socket.trigger("workspace_user:added", userAddedLivePayload("12", "user_resumed"))

    // The replayed stream:activity folds a preview; flush's db.streams.update rejects.
    resolveFirstPage!({ entries: [streamActivityEntry("11", 6)], head: "11" })

    // The flush failure forces a full snapshot reseed (bootstrap called a 2nd time)
    // so the dropped counter state can't sit stale across slim reconnects.
    await vi.waitFor(() => {
      expect(deps.workspaceService.bootstrap).toHaveBeenCalledTimes(2)
    })

    await vi.waitFor(async () => {
      expect(await db.workspaceUsers.get(["ws_1", "user_resumed"])).toBeDefined()
    })
    expect(errorSpy).toHaveBeenCalledWith(
      "Sync catch-up batch flush failed",
      expect.objectContaining({ workspaceId: "ws_1" })
    )

    updateSpy.mockRestore()
    errorSpy.mockRestore()
    engine.destroy()
  })

  it("does not let a stale catch-up run reopen live flow for a newer reconnect cycle", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    let resolveFirstPage: ((value: SyncCatchUpResponse) => void) | undefined
    const catchUp = vi
      .fn()
      .mockImplementationOnce(() => new Promise<SyncCatchUpResponse>((resolve) => (resolveFirstPage = resolve)))
      .mockResolvedValue(emptyPage("11"))
    const engine = new SyncEngine(makeActiveDeps(catchUp))
    const socket = new MockSocket()

    await engine.onConnect(asSocket(socket))
    await vi.waitFor(() => expect(resolveFirstPage).toBeDefined())

    // Reconnect while the first cycle's catch-up is still paging: a new
    // cycle pauses the gate and must own the eventual splice.
    await engine.onConnect(asSocket(socket))
    socket.trigger("workspace_user:added", userAddedLivePayload("20", "user_live"))

    // The stale run completes — it applies its log entry but must NOT
    // resume the gate (the buffered live event stays unapplied until the
    // new cycle's chained run splices it).
    resolveFirstPage!({ entries: [userAddedEntry("11", "user_log")], head: "11" })

    await vi.waitFor(async () => {
      expect(await db.workspaceUsers.get(["ws_1", "user_log"])).toBeDefined()
      expect(await db.workspaceUsers.get(["ws_1", "user_live"])).toBeDefined()
    })
    expect(engine.getSyncCursor()).toBe("20")
    // The new cycle ran its own catch-up from the stale run's end position.
    // The stale run stopped on its short page, so the fetch from 11 is the rerun's.
    const fetchesFromEleven = catchUp.mock.calls.filter((call) => (call[1] as { after: string }).after === "11")
    expect(fetchesFromEleven).toHaveLength(1)
    engine.destroy()
  })

  it("does not apply a late account A snapshot to account B without explicit destroy", async () => {
    const accountA = getActiveDb()
    const accountB = new ThreaDatabase(`threa_test_account_b_${Date.now()}`)
    let resolveBootstrap: ((value: WorkspaceBootstrap) => void) | undefined
    const deps = makeDeps()
    deps.workspaceService.bootstrap.mockImplementationOnce(
      () => new Promise<WorkspaceBootstrap>((resolve) => (resolveBootstrap = resolve))
    )
    const engine = new SyncEngine(deps)
    try {
      const connecting = engine.onConnect(asSocket(new MockSocket()))
      await vi.waitFor(() => expect(resolveBootstrap).toBeDefined())

      bumpAccountGeneration()
      setActiveDb(accountB)
      resolveBootstrap!({
        ...makeWorkspaceBootstrap(),
        workspace: { ...makeWorkspaceBootstrap().workspace, name: "Account A response" },
      })
      await connecting

      expect({ engineDestroyed: engine.isDestroyed, accountBWorkspace: await accountB.workspaces.get("ws_1") }).toEqual(
        {
          engineDestroyed: true,
          accountBWorkspace: undefined,
        }
      )
    } finally {
      engine.destroy()
      setActiveDb(accountA)
      bumpAccountGeneration()
      accountB.close()
      await accountB.delete()
    }
  })

  it("never applies buffered events after destroy (account-switch safety)", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi.fn(() => new Promise<SyncCatchUpResponse>(() => {}))
    const engine = new SyncEngine(makeActiveDeps(catchUp))
    const socket = new MockSocket()

    await engine.onConnect(asSocket(socket))
    socket.trigger("workspace_user:added", userAddedLivePayload("12", "user_live"))

    engine.destroy()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(await db.workspaceUsers.get(["ws_1", "user_live"])).toBeUndefined()
  })
})

describe("SyncEngine sync:heartbeat (active mode)", () => {
  beforeEach(async () => {
    resetRevealGate()
    await Promise.all([
      db.workspaces.clear(),
      db.syncCursors.clear(),
      db.workspaceUsers.clear(),
      db.unreadState.clear(),
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function makeActiveDeps(catchUp: ReturnType<typeof vi.fn>) {
    return {
      ...makeDeps(),
      syncService: { catchUp: catchUp as (...args: unknown[]) => Promise<SyncCatchUpResponse> },
    }
  }

  function emptyPage(head: string): SyncCatchUpResponse {
    return { entries: [], head }
  }

  function userAddedEntry(syncId: string, userId: string): SyncCatchUpResponse["entries"][number] {
    return {
      syncId,
      eventType: "workspace_user:added",
      payload: { workspaceId: "ws_1", user: { id: userId, workspaceId: "ws_1", name: `User ${userId}` } },
      createdAt: new Date().toISOString(),
    }
  }

  function heartbeat(head: string) {
    return { workspaceId: "ws_1", head }
  }

  /** Connect with a persisted cursor at 10 and let the connect catch-up
   *  settle (one page), so heartbeat-triggered calls are distinguishable. */
  async function connectSettledEngine(catchUp: ReturnType<typeof vi.fn>) {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const deps = makeActiveDeps(catchUp)
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await engine.onConnect(asSocket(socket))
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalled())
    // Drain the connect catch-up's remaining microtasks (gate resume).
    await new Promise((resolve) => setTimeout(resolve, 0))
    return { engine, socket, deps }
  }

  it("does not mark a head clean after a short page or a failed run — later heartbeats finish it", async () => {
    const catchUp = vi.fn().mockResolvedValue(emptyPage("10"))
    const { engine, socket } = await connectSettledEngine(catchUp)
    // Run 1 applies entry 11 off a short page (head reports 15) and stops
    // without a confirming fetch; the backend filters entries per user after
    // paging, so the short page does not prove 15 is clean. Run 2 fails on the
    // fetch. Run 3 applies 12. Neither the short page nor the failure may
    // record 15 as seen, or the heartbeats that follow would be ignored.
    catchUp
      .mockResolvedValueOnce({ entries: [userAddedEntry("11", "user_a")], head: "15" })
      .mockRejectedValueOnce(new Error("network blip"))
      .mockResolvedValueOnce({ entries: [userAddedEntry("12", "user_b")], head: "15" })
      .mockResolvedValue(emptyPage("15"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    vi.useFakeTimers()
    socket.trigger("sync:heartbeat", heartbeat("15"))
    vi.advanceTimersByTime(2_500)
    vi.useRealTimers()
    await vi.waitFor(async () => expect(await db.workspaceUsers.get(["ws_1", "user_a"])).toBeDefined())
    await new Promise((resolve) => setTimeout(resolve, 0))
    const afterRunOne = catchUp.mock.calls.length

    vi.useFakeTimers()
    socket.trigger("sync:heartbeat", heartbeat("15"))
    vi.advanceTimersByTime(2_500)
    vi.useRealTimers()
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Sync catch-up failed", expect.anything()))
    expect(catchUp.mock.calls.length).toBe(afterRunOne + 1)
    // Let the failed run settle fully before the retry heartbeat.
    await new Promise((resolve) => setTimeout(resolve, 0))

    vi.useFakeTimers()
    socket.trigger("sync:heartbeat", heartbeat("15"))
    vi.advanceTimersByTime(2_500)
    vi.useRealTimers()

    await vi.waitFor(async () => expect(await db.workspaceUsers.get(["ws_1", "user_b"])).toBeDefined())
    expect(engine.getSyncCursor()).toBe("12")
    errorSpy.mockRestore()
    engine.destroy()
  })

  it("ignores other workspaces' heartbeats and malformed heads", async () => {
    const catchUp = vi.fn().mockResolvedValue(emptyPage("10"))
    const { engine, socket } = await connectSettledEngine(catchUp)
    const baseline = catchUp.mock.calls.length

    vi.useFakeTimers()
    socket.trigger("sync:heartbeat", { workspaceId: "ws_other", head: "99" })
    socket.trigger("sync:heartbeat", { workspaceId: "ws_1", head: "not-a-number" })
    socket.trigger("sync:heartbeat", undefined)
    vi.advanceTimersByTime(10_000)
    vi.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(catchUp.mock.calls.length).toBe(baseline)
    engine.destroy()
  })
})

describe("SyncEngine active-mode reconnect bootstrap slimming", () => {
  beforeEach(async () => {
    resetRevealGate()
    resetAgentActivityStore()
    await Promise.all([
      db.workspaces.clear(),
      db.syncCursors.clear(),
      db.workspaceUsers.clear(),
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.unreadState.clear(),
      db.labels.clear(),
      db.labelAssignments.clear(),
      db.events.clear(),
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function emptyPage(head: string): SyncCatchUpResponse {
    return { entries: [], head }
  }

  function makeReconnectDeps() {
    const catchUp = vi.fn(async () => emptyPage("0"))
    return {
      ...makeDeps(),
      syncService: { catchUp: catchUp as (...args: unknown[]) => Promise<SyncCatchUpResponse> },
    }
  }

  it("skips the full workspace snapshot on an active reconnect", async () => {
    const deps = makeReconnectDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()

    await engine.onConnect(asSocket(socket))
    expect(deps.workspaceService.bootstrap).toHaveBeenCalledTimes(1)
    deps.workspaceService.bootstrap.mockClear()

    // Reconnect: catch-up replay re-seeds every workspace-scoped projection, so
    // the slim path skips the full snapshot refetch.
    await engine.onConnect(asSocket(socket))

    expect(deps.workspaceService.bootstrap).not.toHaveBeenCalled()
    engine.destroy()
  })

  it("re-subscribes member rooms from cached membership on a slim reconnect", async () => {
    const deps = makeReconnectDeps()
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()

    await engine.onConnect(asSocket(socket))
    // Seed the membership AFTER the first bootstrap so its stale-delete reconcile
    // (the empty test bootstrap carries no memberships) can't clear it.
    await db.streamMemberships.put({
      id: "ws_1:stream_member",
      workspaceId: "ws_1",
      streamId: "stream_member",
      memberId: "user_1",
      notificationLevel: null,
      joinedAt: new Date().toISOString(),
      _cachedAt: Date.now(),
    })
    socket.emittedEvents.length = 0

    await engine.onConnect(asSocket(socket))

    await vi.waitFor(() =>
      expect(socket.emittedEvents.some((e) => e.event === "join" && e.args[0] === "ws:ws_1:stream:stream_member")).toBe(
        true
      )
    )
    engine.destroy()
  })

  it("forces a full bootstrap when an active reconnect catch-up reports below the retention floor", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi.fn().mockResolvedValue({ entries: [], head: "500", requiresBootstrap: true })
    const deps = { ...makeReconnectDeps(), syncService: { catchUp } }
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()

    // First connect: full bootstrap, then the below-floor fallback fires a
    // second full bootstrap and jumps the cursor to head.
    await engine.onConnect(asSocket(socket))
    await vi.waitFor(() => expect(engine.getSyncCursor()).toBe("500"))
    deps.workspaceService.bootstrap.mockClear()

    // Reconnect: the slim path itself never fetches the snapshot, so a call
    // here proves the below-floor fallback ran as a forced full bootstrap.
    await engine.onConnect(asSocket(socket))

    await vi.waitFor(() => expect(deps.workspaceService.bootstrap).toHaveBeenCalled())
    engine.destroy()
  })
})

describe("SyncEngine bootstrap query-cache identity", () => {
  beforeEach(async () => {
    resetRevealGate()
    resetApplyWindow()
    await Promise.all([
      db.workspaces.clear(),
      db.workspaceUsers.clear(),
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.streamReadState.clear(),
      db.dmPeers.clear(),
      db.personas.clear(),
      db.bots.clear(),
      db.labels.clear(),
      db.labelAssignments.clear(),
      db.unreadState.clear(),
      db.userPreferences.clear(),
      db.sidebarConfigs.clear(),
      db.workspaceMetadata.clear(),
    ])
  })

  // One frozen base, cloned per call: `makeWorkspaceBootstrap` stamps `new
  // Date()` into createdAt/updatedAt, so two live calls are genuinely different
  // payloads and nothing would compare unchanged.
  let diffBase: WorkspaceBootstrap | undefined

  function diffOnBootstrap(overrides: Partial<WorkspaceBootstrap> = {}): WorkspaceBootstrap {
    diffBase ??= {
      ...makeWorkspaceBootstrap(),
      streams: [
        {
          ...makeStreamBootstrap("stream_id_1").stream,
          lastMessagePreview: {
            messageId: "msg_1",
            content: "hello",
            authorId: "user_1",
            authorName: "Kris",
            createdAt: "2026-01-01T00:00:00Z",
          },
        },
      ] as unknown as WorkspaceBootstrap["streams"],
    }
    return { ...structuredClone(diffBase), ...overrides }
  }

  /** Two warm applies of the same engine; `second` supplies the second payload. */
  async function runTwoWarmBootstraps(second: () => WorkspaceBootstrap): Promise<{
    deps: ReturnType<typeof makeDeps>
    engine: SyncEngine
    afterFirst: WorkspaceBootstrap | undefined
  }> {
    const deps = makeDeps()
    deps.workspaceService.bootstrap.mockResolvedValueOnce(diffOnBootstrap())
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    socket.ackBehavior = "immediate"

    await engine.onConnect(asSocket(socket))
    const afterFirst = deps.queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))

    deps.workspaceService.bootstrap.mockResolvedValueOnce(second())
    await engine.onConnect(asSocket(socket))
    return { deps, engine, afterFirst }
  }

  it("a changed bootstrap replaces the cached object", async () => {
    const { deps, engine, afterFirst } = await runTwoWarmBootstraps(() =>
      diffOnBootstrap({ syncHead: "4242", workspace: { ...diffOnBootstrap().workspace, name: "Renamed" } })
    )

    expect(deps.queryClient.getQueryData(workspaceKeys.bootstrap("ws_1"))).not.toBe(afterFirst)
    expect(deps.queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.workspace.name).toBe(
      "Renamed"
    )
    engine.destroy()
  })

  it("an optimistic preferences patch in the query cache survives an unchanged bootstrap", async () => {
    const deps = makeDeps()
    deps.workspaceService.bootstrap.mockResolvedValueOnce(diffOnBootstrap())
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    socket.ackBehavior = "immediate"

    await engine.onConnect(asSocket(socket))
    const cached = deps.queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!
    deps.queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      ...cached,
      userPreferences: { ...cached.userPreferences, theme: "dark" },
    })

    deps.workspaceService.bootstrap.mockResolvedValueOnce(diffOnBootstrap())
    await engine.onConnect(asSocket(socket))

    expect(
      deps.queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.userPreferences.theme
    ).toBe("dark")
    engine.destroy()
  })
})

describe("SyncEngine first-connect sweep", () => {
  beforeEach(async () => {
    resetRevealGate()
    resetApplyWindow()
    await Promise.all([
      db.workspaces.clear(),
      db.syncCursors.clear(),
      db.workspaceUsers.clear(),
      db.unreadState.clear(),
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.events.clear(),
    ])
  })

  /** A sync service makes onConnect await the cursor load before the sweep, the gap a claimant lands in. */
  function makeSyncDeps() {
    const catchUp = vi.fn(async (): Promise<SyncCatchUpResponse> => ({ entries: [], head: "0" }))
    return { ...makeDeps(), syncService: { catchUp } }
  }

  it("sweeps the open stream with the workspace snapshot and publishes both caches inside one apply window", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    engine.setCurrentStreamId("stream_1")
    const seen: Array<{ open: boolean; workspace: boolean; stream: boolean }> = []
    const stop = subscribeApplyWindow(() =>
      seen.push({
        open: isApplyWindowOpen(),
        workspace: deps.queryClient.getQueryData(workspaceKeys.bootstrap("ws_1")) !== undefined,
        stream: deps.queryClient.getQueryData(streamKeys.bootstrap("ws_1", "stream_1")) !== undefined,
      })
    )

    await engine.onConnect(asSocket(new MockSocket()))
    stop()

    expect(deps.streamService.bootstrap.mock.calls).toEqual([["ws_1", "stream_1", { signal: expect.any(AbortSignal) }]])
    expect(seen).toEqual([
      { open: true, workspace: false, stream: false },
      { open: false, workspace: true, stream: true },
    ])
    engine.destroy()
  })

  it("hands a claimed stream's bootstrap to the query layer instead of a second fetch", async () => {
    const deps = makeSyncDeps()
    const engine = new SyncEngine(deps)
    const connecting = engine.onConnect(asSocket(new MockSocket()))
    const claim = engine.claimStreamBootstrap("stream_2")

    await connecting

    await expect(claim).resolves.toMatchObject({ stream: { id: "stream_2" }, windowVersion: expect.any(Number) })
    expect(deps.streamService.bootstrap.mock.calls).toEqual([["ws_1", "stream_2", { signal: expect.any(AbortSignal) }]])
    engine.destroy()
  })

  it("resolves claims to null when the sweep fails before landing, so the query layer fetches itself", async () => {
    const deps = makeSyncDeps()
    deps.workspaceService.bootstrap.mockRejectedValueOnce(new Error("network down"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const engine = new SyncEngine(deps)
    const connecting = engine.onConnect(asSocket(new MockSocket()))
    const claim = engine.claimStreamBootstrap("stream_2")
    const workspaceClaim = engine.claimWorkspaceBootstrap()
    expect(claim).not.toBeNull()

    await connecting

    await expect(Promise.all([claim, workspaceClaim])).resolves.toEqual([null, null])
    expect([engine.claimStreamBootstrap("stream_2"), engine.claimWorkspaceBootstrap()]).toEqual([null, null])
    errorSpy.mockRestore()
    engine.destroy()
  })
})

describe("SyncEngine guarded recovery decisions", () => {
  beforeEach(async () => {
    resetRevealGate()
    resetApplyWindow()
    await Promise.all([
      db.workspaces.clear(),
      db.syncCursors.clear(),
      db.workspaceUsers.clear(),
      db.unreadState.clear(),
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.events.clear(),
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function makeActiveDeps(catchUp: ReturnType<typeof vi.fn>) {
    return {
      ...makeDeps(),
      syncService: { catchUp: catchUp as (...args: unknown[]) => Promise<SyncCatchUpResponse> },
    }
  }

  function emptyPage(head: string): SyncCatchUpResponse {
    return { entries: [], head }
  }

  function userAddedEntry(syncId: string, userId: string): SyncCatchUpResponse["entries"][number] {
    return {
      syncId,
      eventType: "workspace_user:added",
      payload: { workspaceId: "ws_1", user: { id: userId, workspaceId: "ws_1", name: `User ${userId}` } },
      createdAt: new Date().toISOString(),
    }
  }

  function userAddedLivePayload(syncId: string, userId: string) {
    return { workspaceId: "ws_1", syncId, user: { id: userId, workspaceId: "ws_1", name: `User ${userId}` } }
  }

  async function seedEvent(streamId: string, sequence: number): Promise<void> {
    await db.events.put({
      id: `evt_${sequence}`,
      workspaceId: "ws_1",
      streamId,
      sequence: String(sequence),
      eventType: "message_created",
      payload: {
        messageId: `msg_${sequence}`,
        contentMarkdown: "old",
        contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _sequenceNum: sequence,
      _cachedAt: Date.now(),
    })
  }

  async function settleTasks(): Promise<void> {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  function roomJoins(socket: MockSocket, room: string): number {
    return socket.emittedEvents.filter((event) => event.event === "join" && event.args[0] === room).length
  }

  async function connectAtCursorTen(catchUp: ReturnType<typeof vi.fn>) {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const deps = makeActiveDeps(catchUp)
    const engine = new SyncEngine(deps)
    const socket = new MockSocket()
    await engine.onConnect(asSocket(socket))
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalled())
    await settleTasks()
    return { deps, engine, socket }
  }

  it("should join the stream room on reconnect when a warm HTTP fetch for it is still in flight", async () => {
    const { deps, engine, socket } = await connectAtCursorTen(vi.fn().mockResolvedValue(emptyPage("10")))
    await seedEvent("stream_1", 1)
    const heldWarm = deferred<StreamBootstrap>()
    deps.streamService.bootstrap.mockClear()
    deps.streamService.bootstrap.mockImplementationOnce(() => heldWarm.promise)
    socket.connected = false
    engine.onDisconnect()
    engine.setCurrentStreamId("stream_1")
    await vi.waitFor(() => expect(deps.streamService.bootstrap).toHaveBeenCalledTimes(1))

    socket.connected = true
    const reconnecting = engine.onConnect(asSocket(socket))
    try {
      await vi.waitFor(() => expect(roomJoins(socket, "ws:ws_1:stream:stream_1")).toBe(1))
    } finally {
      heldWarm.resolve(makeStreamBootstrap("stream_1", "2"))
      await reconnecting
      engine.destroy()
    }
  })

  it("should replay the disconnect gap when a live event lands before onConnect's first await resolves", async () => {
    const catchUp = vi.fn().mockResolvedValue(emptyPage("10"))
    const { engine, socket } = await connectAtCursorTen(catchUp)
    engine.getLiveEventSource()!.on("workspace_user:added", () => {})
    catchUp.mockImplementation(async (_workspaceId: string, { after }: { after: string }) =>
      after === "10" ? { entries: [userAddedEntry("11", "user_gap")], head: "12" } : emptyPage("12")
    )

    const reconnecting = engine.onConnect(asSocket(socket))
    socket.trigger("workspace_user:added", userAddedLivePayload("12", "user_live"))
    await reconnecting

    await vi.waitFor(async () => {
      expect({
        gap: (await db.workspaceUsers.get(["ws_1", "user_gap"]))?.id,
        live: (await db.workspaceUsers.get(["ws_1", "user_live"]))?.id,
        cursor: engine.getSyncCursor(),
      }).toEqual({ gap: "user_gap", live: "user_live", cursor: "12" })
    })
    engine.destroy()
  })

  it("should buffer a live event while a heartbeat-triggered catch-up runs", async () => {
    const catchUp = vi.fn().mockResolvedValue(emptyPage("10"))
    const { engine, socket } = await connectAtCursorTen(catchUp)
    const heldPage = deferred<SyncCatchUpResponse>()
    catchUp.mockImplementationOnce(() => heldPage.promise)

    vi.useFakeTimers()
    socket.trigger("sync:heartbeat", { workspaceId: "ws_1", head: "11" })
    vi.advanceTimersByTime(2_500)
    vi.useRealTimers()
    await vi.waitFor(() => expect(catchUp).toHaveBeenCalledTimes(2))
    socket.trigger("workspace_user:added", userAddedLivePayload("12", "user_live"))
    await settleTasks()
    const liveDuringCatchUp = await db.workspaceUsers.get(["ws_1", "user_live"])
    heldPage.resolve({ entries: [userAddedEntry("11", "user_log")], head: "11" })

    await vi.waitFor(async () => expect(await db.workspaceUsers.get(["ws_1", "user_live"])).toBeDefined())
    expect({ liveDuringCatchUp, cursor: engine.getSyncCursor() }).toEqual({
      liveDuringCatchUp: undefined,
      cursor: "12",
    })
    engine.destroy()
  })

  it("should request an event-window re-read for visible streams when handlePageResume runs", async () => {
    const engine = new SyncEngine(makeDeps())
    const refreshVisibleEventReads = vi.spyOn(engine, "refreshVisibleEventReads").mockResolvedValue()

    await engine.handlePageResume()

    expect(refreshVisibleEventReads).toHaveBeenCalledOnce()
    engine.destroy()
  })

  it("should refresh a stream navigated to before the first-connect sweep when the sweep's fetch for it failed", async () => {
    const deps = makeDeps()
    deps.streamService.bootstrap.mockRejectedValueOnce(new Error("network down"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const engine = new SyncEngine(deps)
    engine.setCurrentStreamId("stream_1")

    await engine.onConnect(asSocket(new MockSocket()))

    await vi.waitFor(() =>
      expect(deps.streamService.bootstrap.mock.calls).toEqual([
        ["ws_1", "stream_1", { signal: expect.any(AbortSignal) }],
        ["ws_1", "stream_1", undefined],
      ])
    )
    engine.destroy()
  })

  it("should fetch the full window in the first-connect sweep when a stream has persisted events but no cached bootstrap", async () => {
    const deps = makeDeps()
    await seedEvent("stream_1", 1)
    const engine = new SyncEngine(deps)
    engine.setCurrentStreamId("stream_1")

    await engine.onConnect(asSocket(new MockSocket()))

    expect(deps.streamService.bootstrap.mock.calls).toEqual([["ws_1", "stream_1", { signal: expect.any(AbortSignal) }]])
    engine.destroy()
  })

  it("should fetch the full window on navigation when a stream has persisted events but no cached bootstrap", async () => {
    const deps = makeDeps()
    const engine = new SyncEngine(deps)
    await engine.onConnect(asSocket(new MockSocket()))
    await seedEvent("stream_1", 1)
    deps.streamService.bootstrap.mockClear()

    engine.setCurrentStreamId("stream_1")

    await vi.waitFor(() => expect(deps.streamService.bootstrap.mock.calls).toEqual([["ws_1", "stream_1", undefined]]))
    engine.destroy()
  })

  it("should seed the sync cursor on the next catch-up when the cold workspace bootstrap failed", async () => {
    const deps = makeActiveDeps(vi.fn().mockResolvedValue(emptyPage("42")))
    deps.workspaceService.bootstrap.mockRejectedValueOnce(new Error("network down"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const engine = new SyncEngine(deps)

    await engine.onConnect(asSocket(new MockSocket()))

    await vi.waitFor(() => expect(engine.getSyncCursor()).toBe("42"))
    engine.destroy()
  })

  it.each([
    {
      failure: "the slim reconnect bootstrap",
      arm: (engine: SyncEngine) => {
        void engine
        return vi.spyOn(db.streamMemberships, "where").mockImplementation(() => {
          throw new Error("idb read failed")
        })
      },
    },
    {
      failure: "the pre-catch-up live flush",
      arm: (engine: SyncEngine) =>
        vi.spyOn(engine.getLiveWrites(), "flush").mockRejectedValueOnce(new Error("flush failed")),
    },
  ])("should resume the gate when $failure throws on resume", async ({ arm }) => {
    const { engine, socket } = await connectAtCursorTen(vi.fn().mockResolvedValue(emptyPage("10")))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const failure = arm(engine)

    await engine.refreshAfterConnectivityResume().catch(() => {})
    failure.mockRestore()
    socket.trigger("workspace_user:added", userAddedLivePayload("11", "user_live"))

    await vi.waitFor(async () => expect(await db.workspaceUsers.get(["ws_1", "user_live"])).toBeDefined())
    engine.destroy()
  })

  it("should settle cold claims when a first connect is absorbed by an in-flight bootstrap", async () => {
    const deps = makeDeps()
    const held = deferred<WorkspaceBootstrap>()
    deps.workspaceService.bootstrap.mockImplementationOnce(() => held.promise)
    const engine = new SyncEngine(deps)
    const resuming = engine.refreshAfterConnectivityResume()
    const claim = engine.claimWorkspaceBootstrap()
    let claimSettled = false
    void claim?.then(() => (claimSettled = true))

    const connecting = engine.onConnect(asSocket(new MockSocket()))
    held.resolve(makeWorkspaceBootstrap())
    await Promise.all([resuming, connecting])
    await settleTasks()

    expect(claimSettled).toBe(true)
    engine.destroy()
  })

  it("should heal past a replayed entry with a snapshot when the same entry fails twice", async () => {
    await db.syncCursors.put({ key: "ws_1:sync-log", cursor: "10", updatedAt: Date.now() })
    const catchUp = vi.fn(async (_workspaceId: string, { after }: { after: string }) =>
      after === "10" ? { entries: [userAddedEntry("11", "user_poison")], head: "12" } : emptyPage("12")
    )
    const deps = makeActiveDeps(catchUp)
    const engine = new SyncEngine(deps)
    engine.getLiveEventSource()!.on("workspace_user:added", async (payload: { user: { id: string } }) => {
      if (payload.user.id === "user_poison") throw new Error("cannot apply")
    })
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    await engine.onConnect(asSocket(new MockSocket()))
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Sync catch-up failed", expect.anything()))
    const cursorAfterFirstFailure = engine.getSyncCursor()

    await engine.refreshAfterConnectivityResume()

    await vi.waitFor(() =>
      expect({ cursorAfterFirstFailure, cursor: engine.getSyncCursor() }).toEqual({
        cursorAfterFirstFailure: "10",
        cursor: "12",
      })
    )
    engine.destroy()
  })
})
