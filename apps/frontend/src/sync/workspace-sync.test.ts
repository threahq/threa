import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from "vitest"
import { db, getActiveDb, ThreaDatabase } from "@/db"
import { setActiveDb } from "@/db/database"
import { bumpAccountGeneration } from "@/db/event-writes"
import { getActiveCall, resetActiveCallsStore } from "@/stores/active-calls-store"
import { liveQuery } from "dexie"
import { QueryClient } from "@tanstack/react-query"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { streamKeys } from "@/hooks/use-streams"
import {
  applyReconnectBootstrapBatch,
  applyWorkspaceBootstrap,
  applyWorkspaceIdentity,
  mergeReconnectWorkspaceBootstrap,
  registerWorkspaceSocketHandlers,
} from "./workspace-sync"
import { SocketEventGate } from "./socket-event-gate"
import { applyStreamBootstrap } from "./stream-sync"
import { resetRowConfirmations, rowConfirmedAt } from "./bootstrap-diff"
import { PerfCapture, armPerfCapture, NO_CAPTURE } from "@/lib/perf/capture"
import { savedKeys } from "@/hooks/use-saved"
import { activityKeys } from "@/hooks/use-activity"
import { scheduledKeys } from "@/hooks/use-scheduled"
import { memoKeys } from "@/hooks/use-memos"
import { conversationKeys } from "@/hooks/use-conversations"
import { invitationKeys } from "@/api/invitations"
import { docKeys } from "@/api/docs"
import { workspacesApi } from "@/api/workspaces"
import {
  DEFAULT_SIDEBAR_CONFIG,
  DEFAULT_QUICK_LINKS,
  SIDEBAR_CONFIG_VERSION,
  type ActorCopy,
  type LabelAssignment,
  type SavedMessageView,
  type ScheduledMessageView,
  type Stream,
  type DocListResponse,
  type EmojiEntry,
  type StreamBootstrap,
  type StreamConnection,
  type StreamMember,
  type StreamWithPreview,
  type User,
  type WorkspaceBootstrap,
  type Activity,
  type ConnectedWorkspace,
  DEFAULT_WORKSPACE_SETTINGS,
} from "@threahq/types"
import { assignmentId } from "@/hooks/use-labels"
import {
  getAgentActivityForAnchor,
  getAgentActivityForStream,
  getAgentSession,
  resetAgentActivityStore,
} from "@/stores/agent-activity-store"
import * as agentSubstep from "@/lib/crypto/agent-substep"
import {
  getCachedWorkspaceTables,
  resetWorkspaceStoreCache,
  seedWorkspaceCache,
  subscribeWorkspaceCache,
} from "@/stores/workspace-store"
import type { Socket } from "socket.io-client"
import { SW_MSG_CLEAR_NOTIFICATIONS } from "@/lib/sw-messages"
import { FakeImage, stubImageDecoding, stubImageLoading } from "@/test/image"

function makeBootstrap(overrides: Partial<WorkspaceBootstrap> = {}): WorkspaceBootstrap {
  return {
    workspace: {
      id: "ws_1",
      name: "Test",
      slug: "test",
      iconKey: null,
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    users: [],
    streams: [],
    streamMemberships: [],
    dmPeers: [],
    personas: [],
    bots: [],
    labels: [],
    labelAssignments: [],
    emojis: [],
    emojiWeights: {},
    commands: [],
    unreadCounts: {},
    mentionCounts: {},
    activityCounts: {},
    unreadActivityCount: 0,
    mutedStreamIds: [],
    featureFlags: { workspace: {}, user: {} },
    sidebarConfig: DEFAULT_SIDEBAR_CONFIG,
    userPreferences: {
      workspaceId: "ws_1",
      userId: "user_1",
      theme: "system",
      messageSendMode: "enter",
      messageDisplay: "default",
      accessibility: {
        fontSize: "medium",
        fontFamily: "default",
        reducedMotion: false,
        highContrast: false,
      },
      keyboardShortcuts: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    workspaceSettings: {
      ...DEFAULT_WORKSPACE_SETTINGS,
      workspaceId: "ws_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    ...overrides,
  } as WorkspaceBootstrap
}

function makeStreamBootstrap(streamId: string, overrides: Partial<StreamBootstrap> = {}): StreamBootstrap {
  return {
    stream: {
      id: streamId,
      workspaceId: "ws_1",
      type: "channel",
      displayName: `Stream ${streamId}`,
      slug: streamId,
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
    },
    events: [],
    members: [],
    botMemberIds: [],
    connectedWorkspaces: [],
    membership: null,
    latestSequence: "0",
    hasOlderEvents: false,
    syncMode: "replace",
    unreadCount: 0,
    mentionCount: 0,
    activityCount: 0,
    ...overrides,
  }
}

function makeStream(id: string, overrides: Partial<Stream> = {}): Stream {
  return {
    id,
    workspaceId: "ws_1",
    type: "channel",
    displayName: `Stream ${id}`,
    slug: id,
    description: null,
    visibility: "public",
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    archivedAt: null,
    ...overrides,
  }
}

describe("applyWorkspaceBootstrap (real IndexedDB)", () => {
  beforeEach(async () => {
    await Promise.all([
      db.workspaces.clear(),
      db.workspaceUsers.clear(),
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.streamReadState.clear(),
      db.dmPeers.clear(),
      db.personas.clear(),
      db.bots.clear(),
      db.actorCopies.clear(),
      db.unreadState.clear(),
      db.userPreferences.clear(),
      db.sidebarConfigs.clear(),
      db.workspaceMetadata.clear(),
    ])
  })

  it("runs again from the start when SQLite storage lost its owner before the apply committed", async () => {
    const lost = new DOMException("The tab running SQLite storage closed during this transaction", "OwnerLostError")
    const transaction = vi.spyOn(getActiveDb(), "transaction").mockRejectedValueOnce(lost)
    const bootstrap = makeBootstrap()
    bootstrap.workspace.name = "Landed"

    await applyWorkspaceBootstrap("ws_1", bootstrap, Date.now())
    transaction.mockRestore()

    expect((await db.workspaces.get("ws_1"))?.name).toBe("Landed")
  })

  it("removes stale streams not in bootstrap", async () => {
    const fetchStartedAt = Date.now() - 1000 // fetch started 1s ago

    // Pre-existing stale stream from a previous environment (before fetch started)
    await db.streams.put({
      id: "stream_stale",
      workspaceId: "ws_1",
      type: "channel",
      displayName: "Gone",
      slug: null,
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
      _cachedAt: fetchStartedAt - 86400000, // well before fetch started
    })

    const bootstrap = makeBootstrap({
      streams: [
        {
          id: "stream_current",
          workspaceId: "ws_1",
          type: "channel",
          displayName: "Current",
          slug: null,
          description: null,
          visibility: "public",
          parentStreamId: null,
          rootStreamId: null,
          companionMode: "off",
          companionPersonaId: null,
          createdBy: "user_1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          lastMessagePreview: null,
        },
      ] as WorkspaceBootstrap["streams"],
    })

    await applyWorkspaceBootstrap("ws_1", bootstrap, fetchStartedAt)

    // Stale stream should be gone
    expect(await db.streams.get(["ws_1", "stream_stale"])).toBeUndefined()
    // Current stream should exist
    expect(await db.streams.get(["ws_1", "stream_current"])).toBeDefined()
  })

  it("adds and removes streams in one commit, so a live query sees a single change", async () => {
    const fetchStartedAt = Date.now() - 1000
    const now = new Date().toISOString()
    const stream = {
      workspaceId: "ws_1",
      type: "channel",
      slug: null,
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    } as const
    await db.streams.put({ ...stream, id: "stream_stale", displayName: "Gone", _cachedAt: fetchStartedAt - 86400000 })
    const bootstrap = makeBootstrap({
      streams: [{ ...stream, id: "stream_current", displayName: "Current", lastMessagePreview: null }],
    })

    const seen: string[][] = []
    let resolveFirst: (() => void) | undefined
    const first = new Promise<void>((resolve) => {
      resolveFirst = resolve
    })
    const subscription = liveQuery(() => db.streams.orderBy("[workspaceId+id]").primaryKeys()).subscribe((keys) => {
      seen.push(keys.map(([, id]) => id))
      resolveFirst?.()
    })
    try {
      await first
      await applyWorkspaceBootstrap("ws_1", bootstrap, fetchStartedAt)
      await new Promise((resolve) => setTimeout(resolve, 50))
    } finally {
      subscription.unsubscribe()
    }

    expect(seen).toEqual([["stream_stale"], ["stream_current"]])
  })

  it("preserves streams written by socket handlers DURING the fetch (race condition)", async () => {
    const fetchStartedAt = Date.now() - 500 // fetch started 500ms ago

    // Stream created via socket AFTER fetch started (during the fetch window)
    await db.streams.put({
      id: "stream_socket",
      workspaceId: "ws_1",
      type: "channel",
      displayName: "New via socket",
      slug: null,
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
      _cachedAt: fetchStartedAt + 100, // written 100ms after fetch started
    })

    // Bootstrap doesn't include this stream (snapshot taken before it existed)
    await applyWorkspaceBootstrap("ws_1", makeBootstrap(), fetchStartedAt)

    // Socket-handler stream MUST survive — _cachedAt > fetchStartedAt
    expect(await db.streams.get(["ws_1", "stream_socket"])).toBeDefined()
  })

  it("persists the bootstrap streamReadState map to IDB — every member stream, present nulls included", async () => {
    await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        streamReadState: {
          stream_a: { lastReadEventId: null, lastReadSequence: null, lastReadAt: "2026-02-01T00:00:00.000Z" },
          stream_b: { lastReadEventId: "evt_9", lastReadSequence: "42", lastReadAt: "2026-02-02T00:00:00.000Z" },
        },
      })
    )

    // A null watermark is an authoritative explicit frontier — the row exists.
    expect(await db.streamReadState.get("ws_1:stream_a")).toMatchObject({
      workspaceId: "ws_1",
      streamId: "stream_a",
      lastReadEventId: null,
      lastReadSequence: null,
      lastReadAt: "2026-02-01T00:00:00.000Z",
    })
    expect(await db.streamReadState.get("ws_1:stream_b")).toMatchObject({
      lastReadEventId: "evt_9",
      lastReadSequence: "42",
    })
  })

  it("writes no read-state rows for a pre-cutover bootstrap lacking the map (membership fallback)", async () => {
    await applyWorkspaceBootstrap("ws_1", makeBootstrap())
    expect(await db.streamReadState.count()).toBe(0)
  })

  it("an omitted streamReadState map is NOT authoritative — the stale sweep preserves standalone rows", async () => {
    const fetchStartedAt = Date.now() - 1000

    // Standalone rows written before this fetch — including an explicit-NULL
    // frontier and a high-sequence one.
    await db.streamReadState.bulkPut([
      {
        id: "ws_1:stream_null",
        workspaceId: "ws_1",
        streamId: "stream_null",
        lastReadEventId: null,
        lastReadSequence: "0",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
      {
        id: "ws_1:stream_high",
        workspaceId: "ws_1",
        streamId: "stream_high",
        lastReadEventId: "evt_99",
        lastReadSequence: "99",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
    ])

    // Old server / cached payload: the map is omitted, not empty.
    await applyWorkspaceBootstrap("ws_1", makeBootstrap(), fetchStartedAt)

    expect(await db.streamReadState.get("ws_1:stream_null")).toMatchObject({
      lastReadEventId: null,
      lastReadSequence: "0",
    })
    expect(await db.streamReadState.get("ws_1:stream_high")).toMatchObject({
      lastReadEventId: "evt_99",
      lastReadSequence: "99",
    })
  })

  it("a present empty streamReadState map still preserves omitted rows — the member-only map is never a deletion authority", async () => {
    const fetchStartedAt = Date.now() - 1000

    // The map enumerates member streams only; these rows are for streams the
    // map never enumerates (nonmember thread lazy state). Even an explicit
    // `{}` ("no member frontiers") says nothing about them.
    await db.streamReadState.bulkPut([
      {
        id: "ws_1:stream_null",
        workspaceId: "ws_1",
        streamId: "stream_null",
        lastReadEventId: null,
        lastReadSequence: "0",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
      {
        id: "ws_1:stream_high",
        workspaceId: "ws_1",
        streamId: "stream_high",
        lastReadEventId: "evt_99",
        lastReadSequence: "99",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
    ])

    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ streamReadState: {} }), fetchStartedAt)

    expect(await db.streamReadState.count()).toBe(2)
    expect(await db.streamReadState.get("ws_1:stream_null")).toMatchObject({
      lastReadEventId: null,
      lastReadSequence: "0",
    })
    expect(await db.streamReadState.get("ws_1:stream_high")).toMatchObject({
      lastReadEventId: "evt_99",
      lastReadSequence: "99",
    })
  })

  it("a present map upserts its member rows while preserving omitted nonmember lazy rows", async () => {
    const fetchStartedAt = Date.now() - 1000

    await db.streamReadState.bulkPut([
      {
        id: "ws_1:stream_member",
        workspaceId: "ws_1",
        streamId: "stream_member",
        lastReadEventId: "evt_old",
        lastReadSequence: "5",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
      {
        // A nonmember thread's lazy frontier — the member-only bootstrap map
        // never enumerates it, so the apply must not touch it.
        id: "ws_1:stream_thread",
        workspaceId: "ws_1",
        streamId: "stream_thread",
        lastReadEventId: "evt_thread",
        lastReadSequence: "12",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
    ])

    await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        streamReadState: {
          stream_member: { lastReadEventId: "evt_new", lastReadSequence: "9", lastReadAt: null },
        },
      }),
      fetchStartedAt
    )

    expect(await db.streamReadState.get("ws_1:stream_member")).toMatchObject({
      lastReadEventId: "evt_new",
      lastReadSequence: "9",
    })
    expect(await db.streamReadState.get("ws_1:stream_thread")).toMatchObject({
      lastReadEventId: "evt_thread",
      lastReadSequence: "12",
    })
  })

  it("an in-flight bootstrap never restores a stale frontier over a live read (snapshot E50, local E100)", async () => {
    const fetchStartedAt = Date.now() - 500

    // A live read landed during the fetch window — the snapshot predates it.
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_100",
      lastReadSequence: "100",
      lastReadAt: null,
      _cachedAt: fetchStartedAt + 100,
    })

    const { bootstrap: returned } = await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        streamReadState: {
          stream_1: { lastReadEventId: "evt_50", lastReadSequence: "50", lastReadAt: null },
        },
      }),
      fetchStartedAt
    )

    expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
      lastReadEventId: "evt_100",
      lastReadSequence: "100",
    })
    // The query cache the caller writes from the return value can't regress either.
    expect(returned.streamReadState?.stream_1?.lastReadEventId).toBe("evt_100")
    expect(returned.streamReadState?.stream_1?.lastReadSequence).toBe("100")
  })

  it("an in-flight bootstrap never restores a frontier over a live explicit unread (snapshot E100, local NULL)", async () => {
    const fetchStartedAt = Date.now() - 500

    // Explicit mark-unread during the fetch window parked the frontier before
    // the first message — a sanctioned regress no max(sequence) rule protects.
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: null,
      lastReadSequence: null,
      lastReadAt: null,
      _cachedAt: fetchStartedAt + 100,
    })

    const { bootstrap: returned } = await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        streamReadState: {
          stream_1: { lastReadEventId: "evt_100", lastReadSequence: "100", lastReadAt: null },
        },
      }),
      fetchStartedAt
    )

    expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
      lastReadEventId: null,
      lastReadSequence: null,
    })
    expect(returned.streamReadState?.stream_1?.lastReadEventId).toBeNull()
  })

  it("an untouched stream applies the server snapshot over an older local row", async () => {
    const fetchStartedAt = Date.now() - 500

    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_5",
      lastReadSequence: "5",
      lastReadAt: null,
      _cachedAt: fetchStartedAt - 1000,
    })

    const { bootstrap: returned } = await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        streamReadState: {
          stream_1: { lastReadEventId: "evt_50", lastReadSequence: "50", lastReadAt: null },
        },
      }),
      fetchStartedAt
    )

    expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
      lastReadEventId: "evt_50",
      lastReadSequence: "50",
    })
    expect(returned.streamReadState?.stream_1?.lastReadEventId).toBe("evt_50")
  })

  it("persists the bootstrap sidebar config to IDB", async () => {
    await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        sidebarConfig: {
          version: SIDEBAR_CONFIG_VERSION,
          basePreset: "all",
          sections: [{ id: "channels", spec: { kind: "type", streamType: "channel" } }],
          quickLinks: DEFAULT_QUICK_LINKS,
        },
      }),
      Date.now()
    )

    const stored = await db.sidebarConfigs.get("ws_1")
    expect(stored?.config).toEqual({
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "all",
      sections: [{ id: "channels", spec: { kind: "type", streamType: "channel" } }],
      quickLinks: DEFAULT_QUICK_LINKS,
    })
  })

  it("removes stale users not in bootstrap", async () => {
    const fetchStartedAt = Date.now() - 1000

    await db.workspaceUsers.put({
      id: "user_gone",
      workspaceId: "ws_1",
      workosUserId: "workos_gone",
      email: "gone@test.com",
      role: "member",
      slug: "gone",
      name: "Gone User",
      description: null,
      avatarUrl: null,
      timezone: null,
      locale: null,
      pronouns: null,
      phone: null,
      githubUsername: null,
      statusEmoji: null,
      statusText: null,
      statusExpiresAt: null,
      statusPausesNotifications: false,
      notificationsPausedUntil: null,
      notificationsPausedIndefinitely: false,
      setupCompleted: true,
      joinedAt: new Date().toISOString(),
      _cachedAt: fetchStartedAt - 86400000,
    })

    await applyWorkspaceBootstrap("ws_1", makeBootstrap(), fetchStartedAt)

    expect(await db.workspaceUsers.get(["ws_1", "user_gone"])).toBeUndefined()
  })

  it("persists host actor copies from the bootstrap and sweeps copies it no longer carries", async () => {
    const fetchStartedAt = Date.now() - 1000
    await db.actorCopies.put({ ...makeActorCopy("persona_gone", "Gone"), _cachedAt: fetchStartedAt - 86400000 })

    await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({ actorCopies: [makeActorCopy("persona_host", "Host Persona", "🧵")] }),
      fetchStartedAt
    )

    expect(await db.actorCopies.toArray()).toEqual([
      { ...makeActorCopy("persona_host", "Host Persona", "🧵"), _cachedAt: expect.any(Number) },
    ])
  })

  it.each([
    ["full", (at: number) => applyWorkspaceBootstrap("ws_1", makeBootstrap(), at)],
    [
      "reconnect",
      (at: number) => applyReconnectBootstrapBatch("ws_1", makeBootstrap(), new Map(), new Set(), new Set(), at),
    ],
  ])("should keep cached actor copies when a %s bootstrap from an older server omits them", async (_, apply) => {
    const fetchStartedAt = Date.now() - 1000
    const cached = { ...makeActorCopy("persona_host", "Host Persona"), _cachedAt: fetchStartedAt - 86400000 }
    await db.actorCopies.put(cached)
    resetWorkspaceStoreCache()

    await apply(fetchStartedAt)

    expect({ stored: await db.actorCopies.toArray(), seeded: getCachedWorkspaceTables("ws_1").actorCopies }).toEqual({
      stored: [cached],
      seeded: [cached],
    })
  })

  it("persists host actor copies from a reconnect bootstrap batch", async () => {
    await applyReconnectBootstrapBatch(
      "ws_1",
      makeBootstrap({ actorCopies: [makeActorCopy("bot_host", "Host Bot", "🤖")] }),
      new Map(),
      new Set(),
      new Set(),
      Date.now()
    )

    expect(await db.actorCopies.toArray()).toEqual([
      { ...makeActorCopy("bot_host", "Host Bot", "🤖"), _cachedAt: expect.any(Number) },
    ])
  })

  it("skips cleanup when fetchStartedAt is not provided", async () => {
    // Pre-existing stream
    await db.streams.put({
      id: "stream_keep",
      workspaceId: "ws_1",
      type: "channel",
      displayName: "Keep",
      slug: null,
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
      _cachedAt: Date.now() - 86400000,
    })

    // No fetchStartedAt → no cleanup (e.g., cache-seed path)
    await applyWorkspaceBootstrap("ws_1", makeBootstrap())

    expect(await db.streams.get(["ws_1", "stream_keep"])).toBeDefined()
  })

  it("should persist the Meet Ariadne stream id so the checklist survives a reload", async () => {
    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ onboardingStreamId: "stream_meet" }))

    expect((await db.workspaceMetadata.get("ws_1"))?.onboardingStreamId).toBe("stream_meet")
  })

  it("should persist the partner workspaces so their names and icons survive a reload", async () => {
    const otherWorkspaces = [{ id: "ws_globex", name: "Globex", iconKey: "avatars/ws_globex/workspace/1" }]
    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ otherWorkspaces }))

    const { renderHook } = await import("@testing-library/react")
    const { useWorkspaceMetadata } = await import("@/stores/workspace-store")
    const { result } = renderHook(() => useWorkspaceMetadata("ws_1"))
    expect({
      stored: (await db.workspaceMetadata.get("ws_1"))?.otherWorkspaces,
      store: result.current?.otherWorkspaces,
    }).toEqual({ stored: otherWorkspaces, store: otherWorkspaces })
  })

  it("should keep the Meet Ariadne stream id when a snapshot fetched before the click lacks it", async () => {
    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ onboardingStreamId: "stream_meet" }))
    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ onboardingStreamId: null }))

    expect((await db.workspaceMetadata.get("ws_1"))?.onboardingStreamId).toBe("stream_meet")
    const { renderHook } = await import("@testing-library/react")
    const { useWorkspaceMetadata } = await import("@/stores/workspace-store")
    const { result } = renderHook(() => useWorkspaceMetadata("ws_1"))
    expect(result.current?.onboardingStreamId).toBe("stream_meet")
  })

  it("persists archived roots from bootstrap.archivedStreams and the sweep keeps them", async () => {
    const fetchStartedAt = Date.now()
    const archivedRoot = makeStream("stream_arch_root", { archivedAt: "2026-01-01T00:00:00Z" })

    // A root live-archived in a prior session, now stale in IDB and absent from
    // the active `streams` snapshot — old behaviour swept it on reload.
    await db.streams.put({ ...archivedRoot, _cachedAt: fetchStartedAt - 86400000 })

    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ archivedStreams: [archivedRoot] }), fetchStartedAt)

    const row = await db.streams.get(["ws_1", "stream_arch_root"])
    expect(row).toBeDefined()
    expect(row?.archivedAt).toBe("2026-01-01T00:00:00Z")
  })

  it("keeps an archived root's newer count and title over an older bootstrap snapshot", async () => {
    const fetchStartedAt = Date.now()
    const current = makeStream("stream_arch_revision", {
      archivedAt: "2026-01-01T00:00:00Z",
      displayName: "new title",
      displayNameRevision: 4,
      messageCount: 12,
      messageCountRevision: 12,
    })
    await db.streams.put({ ...current, _cachedAt: fetchStartedAt - 1000 })

    await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        archivedStreams: [
          { ...current, displayName: "old title", displayNameRevision: 2, messageCount: 9, messageCountRevision: 9 },
        ],
      }),
      fetchStartedAt
    )

    expect(await db.streams.get(["ws_1", current.id])).toMatchObject({
      displayName: "new title",
      displayNameRevision: 4,
      messageCount: 12,
      messageCountRevision: 12,
    })
  })

  it("seeds archived roots into the synchronous in-memory cache (no first-paint flash)", async () => {
    const fetchStartedAt = Date.now()
    const archivedRoot = makeStream("stream_arch_seed", { archivedAt: "2026-01-01T00:00:00Z" })

    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ archivedStreams: [archivedRoot] }), fetchStartedAt)

    // The seed is what the first render reads before the async IDB query
    // resolves; if archived roots are missing here, isStreamArchived is blind
    // for one frame and archived-root drafts flash visible.
    const { renderHook } = await import("@testing-library/react")
    const { useWorkspaceStreamsRaw } = await import("@/stores/workspace-store")
    const { result } = renderHook(() => useWorkspaceStreamsRaw("ws_1"))
    expect(result.current.map((s) => s.id)).toContain("stream_arch_seed")
  })

  it("preserves an existing row's lastMessagePreview when re-persisting an archived root", async () => {
    const fetchStartedAt = Date.now()
    const archivedRoot = makeStream("stream_arch_root", { archivedAt: "2026-01-01T00:00:00Z" })

    await db.streams.put({
      ...archivedRoot,
      lastMessagePreview: {
        authorId: "user_1",
        authorType: "user",
        content: "kept",
        createdAt: "2026-01-01T00:00:00Z",
      },
      _cachedAt: fetchStartedAt - 1000,
    })

    // Bootstrap ships the slim archived root (no preview); the merge must not
    // clobber the preview the live-archived row already carried.
    await applyWorkspaceBootstrap("ws_1", makeBootstrap({ archivedStreams: [archivedRoot] }), fetchStartedAt)

    const row = await db.streams.get(["ws_1", "stream_arch_root"])
    expect(row?.lastMessagePreview?.content).toBe("kept")
  })

  it("persists the bootstrap feature-flag layers to workspaceMetadata", async () => {
    await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({ featureFlags: { workspace: { calls: "off" }, user: { newComposer: "on" } } }),
      Date.now()
    )

    const stored = await db.workspaceMetadata.get("ws_1")
    expect(stored?.featureFlags).toEqual({ workspace: { calls: "off" }, user: { newComposer: "on" } })
  })

  it("writes undefined featureFlags when the bootstrap omits them (old server)", async () => {
    const bootstrap = makeBootstrap()
    delete bootstrap.featureFlags

    await applyWorkspaceBootstrap("ws_1", bootstrap, Date.now())

    const stored = await db.workspaceMetadata.get("ws_1")
    expect(stored?.featureFlags).toBeUndefined()
  })

  it("applies stream bootstraps inside the reconnect batch transaction", async () => {
    const streamId = "stream_reconnect_batch"

    await applyReconnectBootstrapBatch(
      "ws_1",
      makeBootstrap({ streams: [{ ...makeStreamBootstrap(streamId).stream, lastMessagePreview: null }] }),
      new Map([[streamId, makeStreamBootstrap(streamId)]]),
      new Set(),
      new Set(),
      Date.now()
    )

    expect((await db.streams.get(["ws_1", streamId]))?.id).toBe(streamId)
  })

  it("keeps reconnect stream writes and call publication in their original account", async () => {
    const accountA = getActiveDb()
    const accountB = new ThreaDatabase(`reconnect_account_b_${Date.now()}`)
    await accountB.open()
    const streamId = "stream_account_a"
    const bootstrap = makeStreamBootstrap(streamId, {
      events: [
        {
          id: "evt_account_a",
          streamId,
          sequence: "1",
          eventType: "message_created",
          payload: { messageId: "msg_account_a", contentMarkdown: "Account A" },
          actorId: "user_1",
          actorType: "user",
          createdAt: new Date().toISOString(),
        },
      ],
      latestSequence: "1",
      readState: { lastReadEventId: "evt_account_a", lastReadSequence: "1", lastReadAt: null },
      activeCall: {
        callId: "call_account_a",
        mode: "audio_only",
        participantCount: 1,
        participantUserIds: ["user_1"],
        selfLiveParticipant: true,
      },
    })
    const bulkGet = accountA.events.bulkGet.bind(accountA.events)
    const switchDuringApply = vi.spyOn(accountA.events, "bulkGet").mockImplementationOnce((keys) => {
      bumpAccountGeneration()
      setActiveDb(accountB)
      resetActiveCallsStore()
      return bulkGet(keys)
    })
    try {
      await applyReconnectBootstrapBatch(
        "ws_1",
        makeBootstrap(),
        new Map([[streamId, bootstrap]]),
        new Set(),
        new Set()
      )
      expect({
        switched: switchDuringApply.mock.calls.length > 0,
        events: await accountB.events.toArray(),
        streams: await accountB.streams.toArray(),
        readState: await accountB.streamReadState.toArray(),
        slots: await accountB.slots.toArray(),
        call: getActiveCall("ws_1", "call_account_a"),
      }).toEqual({ switched: true, events: [], streams: [], readState: [], slots: [], call: null })
    } finally {
      switchDuringApply.mockRestore()
      setActiveDb(accountA)
      bumpAccountGeneration()
      resetActiveCallsStore()
      await accountB.delete()
    }
  })

  it("applies stream terminal events after seeding the reconnect running set", async () => {
    const streamId = "stream_reconnect_agent"
    const completedAt = "2026-08-27T11:25:37.971Z"
    const streamBootstrap = makeStreamBootstrap(streamId, {
      events: [
        {
          id: "evt_agent_completed",
          streamId,
          sequence: "2",
          eventType: "agent_session:completed",
          payload: {
            sessionId: "session_settled",
            stepCount: 2,
            messageCount: 1,
            duration: 10_000,
            completedAt,
          },
          actorId: "persona_ariadne",
          actorType: "persona",
          createdAt: completedAt,
        },
      ],
      latestSequence: "2",
    })

    await applyReconnectBootstrapBatch(
      "ws_1",
      makeBootstrap({
        streams: [{ ...streamBootstrap.stream, lastMessagePreview: null }],
        activeAgentSessions: [
          {
            sessionId: "session_settled",
            streamId,
            rootStreamId: streamId,
            personaName: "Ariadne",
            startedAt: "2026-08-27T11:24:59.119Z",
          },
        ],
      }),
      new Map([[streamId, streamBootstrap]]),
      new Set([streamId]),
      new Set(),
      Date.now()
    )

    expect(getAgentActivityForStream("ws_1", streamId)).toEqual([])
  })

  it("persists feature-flag layers on the reconnect apply path too", async () => {
    await applyReconnectBootstrapBatch(
      "ws_1",
      makeBootstrap({ featureFlags: { workspace: { calls: "off" }, user: {} } }),
      new Map(),
      new Set(),
      new Set(),
      Date.now()
    )

    const stored = await db.workspaceMetadata.get("ws_1")
    expect(stored?.featureFlags).toEqual({ workspace: { calls: "off" }, user: {} })
  })

  it("preserves standalone read-state rows on reconnect when the map is omitted (old server)", async () => {
    const fetchStartedAt = Date.now() - 1000

    await db.streamReadState.bulkPut([
      {
        id: "ws_1:stream_null",
        workspaceId: "ws_1",
        streamId: "stream_null",
        lastReadEventId: null,
        lastReadSequence: "0",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
      {
        id: "ws_1:stream_high",
        workspaceId: "ws_1",
        streamId: "stream_high",
        lastReadEventId: "evt_99",
        lastReadSequence: "99",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
    ])

    // makeBootstrap() omits streamReadState — not authoritative on reconnect
    // either: the omission propagates through the merge and nothing is swept.
    await applyReconnectBootstrapBatch("ws_1", makeBootstrap(), new Map(), new Set(), new Set(), fetchStartedAt)

    expect(await db.streamReadState.get("ws_1:stream_null")).toMatchObject({
      lastReadEventId: null,
      lastReadSequence: "0",
    })
    expect(await db.streamReadState.get("ws_1:stream_high")).toMatchObject({
      lastReadEventId: "evt_99",
      lastReadSequence: "99",
    })
  })

  it("preserves omitted nonmember rows through a reconnect apply with a present map", async () => {
    const fetchStartedAt = Date.now() - 1000

    await db.streamReadState.bulkPut([
      {
        // A nonmember thread's lazy frontier — the member-only map never
        // enumerates it, so the reconnect apply must not touch it.
        id: "ws_1:stream_thread",
        workspaceId: "ws_1",
        streamId: "stream_thread",
        lastReadEventId: "evt_thread",
        lastReadSequence: "12",
        lastReadAt: null,
        _cachedAt: fetchStartedAt - 500,
      },
    ])

    await applyReconnectBootstrapBatch(
      "ws_1",
      makeBootstrap({
        streamReadState: {
          stream_member: { lastReadEventId: "evt_m", lastReadSequence: "3", lastReadAt: null },
        },
      }),
      new Map(),
      new Set(),
      new Set(),
      fetchStartedAt
    )

    expect(await db.streamReadState.get("ws_1:stream_thread")).toMatchObject({
      lastReadEventId: "evt_thread",
      lastReadSequence: "12",
    })
    expect(await db.streamReadState.get("ws_1:stream_member")).toMatchObject({
      lastReadEventId: "evt_m",
      lastReadSequence: "3",
    })
  })

  it("preserves a frontier written DURING the reconnect fetch window (newer _cachedAt)", async () => {
    const fetchStartedAt = Date.now() - 1000

    await db.streamReadState.bulkPut([
      {
        // Written after the fetch started (e.g. a stream:read arrived mid-fetch)
        // for a stream NOT in successfulStreamBootstraps — must survive.
        id: "ws_1:stream_live",
        workspaceId: "ws_1",
        streamId: "stream_live",
        lastReadEventId: "evt_live",
        lastReadSequence: "99",
        lastReadAt: null,
        _cachedAt: fetchStartedAt + 100,
      },
    ])

    await applyReconnectBootstrapBatch(
      "ws_1",
      makeBootstrap({
        streamReadState: {
          stream_other: { lastReadEventId: "evt_o", lastReadSequence: "1", lastReadAt: null },
        },
      }),
      new Map(),
      new Set(), // stream_live NOT in successfulStreamBootstraps
      new Set(),
      fetchStartedAt
    )

    // The locally-written frontier survives untouched.
    expect(await db.streamReadState.get("ws_1:stream_live")).toMatchObject({
      lastReadEventId: "evt_live",
      lastReadSequence: "99",
    })
  })

  describe("the bootstrap row diff", () => {
    interface DiffTable {
      name: string
      toArray: () => Promise<Array<{ id: string; _cachedAt: number }>>
      bulkPut: (rows: Array<{ id: string; _cachedAt: number }>) => Promise<unknown>
    }

    function diffTables(): DiffTable[] {
      return [
        db.workspaces,
        db.workspaceUsers,
        db.streams,
        db.streamMemberships,
        db.streamReadState,
        db.dmPeers,
        db.personas,
        db.bots,
        db.labels,
        db.labelAssignments,
        db.unreadState,
        db.userPreferences,
        db.sidebarConfigs,
        db.workspaceMetadata,
      ] as unknown as DiffTable[]
    }

    async function stampCachedAt(value: number): Promise<void> {
      for (const table of diffTables()) {
        const rows = await table.toArray()
        if (rows.length > 0) await table.bulkPut(rows.map((row) => ({ ...row, _cachedAt: value })))
      }
    }

    async function cachedAtSnapshot(): Promise<Record<string, number>> {
      const snapshot: Record<string, number> = {}
      for (const table of diffTables()) {
        for (const row of await table.toArray()) snapshot[`${table.name}:${row.id}`] = row._cachedAt
      }
      return snapshot
    }

    let diffBase: WorkspaceBootstrap | undefined

    function diffBootstrap(overrides: Partial<WorkspaceBootstrap> = {}): WorkspaceBootstrap {
      diffBase ??= makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [
          { ...makeStream("stream_d1"), lastMessagePreview: null },
          { ...makeStream("stream_d2"), lastMessagePreview: null },
        ] as WorkspaceBootstrap["streams"],
        streamMemberships: [
          { streamId: "stream_d1", memberId: "member_1", notificationLevel: null, joinedAt: "2026-01-01T00:00:00Z" },
        ],
        streamReadState: {
          stream_d1: { lastReadEventId: "evt_1", lastReadSequence: "3", lastReadAt: "2026-01-01T00:00:00Z" },
        },
        dmPeers: [{ userId: "member_1", streamId: "stream_d2" }],
        personas: [
          {
            id: "persona_d1",
            workspaceId: "ws_1",
            slug: "ariadne",
            name: "Ariadne",
            description: null,
            avatarEmoji: null,
            avatarUrl: null,
            systemPrompt: null,
            model: "openrouter:anthropic/claude-sonnet-5",
            temperature: null,
            maxTokens: null,
            enabledTools: null,
            managedBy: "workspace",
            ownerUserId: null,
            status: "active",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        ],
        bots: [
          {
            id: "bot_d1",
            workspaceId: "ws_1",
            type: "shared",
            ownerUserId: null,
            readsAsOwner: false,
            traits: [],
            slug: "helper",
            name: "Helper",
            description: null,
            avatarEmoji: null,
            avatarUrl: null,
            archivedAt: null,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        ],
        labels: [
          {
            id: "label_d1",
            workspaceId: "ws_1",
            creatorActorType: "user",
            creatorUserId: "member_1",
            name: "Focus",
            slug: "focus",
            color: "blue",
            emoji: null,
            description: null,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
            archivedAt: null,
          },
        ],
        labelAssignments: [
          {
            labelId: "label_d1",
            resourceType: "stream",
            resourceId: "stream_d1",
            actorType: "user",
            userId: "member_1",
            workspaceId: "ws_1",
            assignedAt: "2026-01-01T00:00:00Z",
          },
        ],
        unreadCounts: { stream_d1: 2 },
        mentionCounts: { stream_d1: 1 },
        activityCounts: { stream_d1: 2 },
        unreadActivityCount: 2,
      })
      return { ...structuredClone(diffBase), ...overrides }
    }

    beforeEach(async () => {
      resetRowConfirmations()
      await Promise.all([db.labels.clear(), db.labelAssignments.clear()])
    })

    afterEach(() => {
      armPerfCapture(NO_CAPTURE)
    })

    it("a second identical bootstrap writes no rows", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)
      const before = await cachedAtSnapshot()

      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())

      expect(await cachedAtSnapshot()).toEqual(before)
      expect(Object.values(before).every((value) => value === 1)).toBe(true)
      expect(await db.streams.get(["ws_1", "stream_d1"])).toBeDefined()
      expect(await db.streams.get(["ws_1", "stream_d2"])).toBeDefined()
    })

    it("a second identical bootstrap reports rowsWritten 0", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      const rowCount = Object.keys(await cachedAtSnapshot()).length

      const capture = new PerfCapture()
      armPerfCapture(capture)
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())

      const samples = capture.snapshot()
      expect(samples.filter((s) => s.name === "bootstrap.rowsWritten").map((s) => s.value)).toEqual([0])
      expect(samples.filter((s) => s.name === "bootstrap.rowsSkipped").map((s) => s.value)).toEqual([rowCount])
    })

    it("the stale sweep drops a deleted row's confirmation", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())
      expect(rowConfirmedAt("ws_1", "streams", "stream_d2")).toBeDefined()

      await applyWorkspaceBootstrap(
        "ws_1",
        diffBootstrap({
          streams: [{ ...makeStream("stream_d1"), lastMessagePreview: null }] as WorkspaceBootstrap["streams"],
        }),
        Date.now()
      )

      expect(await db.streams.get(["ws_1", "stream_d2"])).toBeUndefined()
      expect(rowConfirmedAt("ws_1", "streams", "stream_d2")).toBeUndefined()
    })

    it("a changed row is written and its neighbours are not", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)

      const base = diffBootstrap()
      const changed = diffBootstrap({
        streams: base.streams.map((s) => (s.id === "stream_d1" ? { ...s, displayName: "Renamed" } : s)),
      })
      await applyWorkspaceBootstrap("ws_1", changed, Date.now())

      expect((await db.streams.get(["ws_1", "stream_d1"]))?.displayName).toBe("Renamed")
      expect((await db.streams.get(["ws_1", "stream_d1"]))?._cachedAt).toBeGreaterThan(1)
      expect((await db.streams.get(["ws_1", "stream_d2"]))?._cachedAt).toBe(1)
      expect((await db.workspaceUsers.get(["ws_1", "member_1"]))?._cachedAt).toBe(1)
    })

    it("a row present in the bootstrap but skipped by the diff is never swept", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)

      const fetchStartedAt = Date.now()
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), fetchStartedAt)

      expect(await db.streams.get(["ws_1", "stream_d1"])).toBeDefined()
      expect(await db.streams.get(["ws_1", "stream_d2"])).toBeDefined()
      expect(await db.workspaceUsers.get(["ws_1", "member_1"])).toBeDefined()
      expect(await db.streamMemberships.get("ws_1:stream_d1")).toBeDefined()
      expect((await db.streams.get(["ws_1", "stream_d1"]))?._cachedAt).toBe(1)
    })

    it("a stream written by a socket handler during the fetch window and absent from the snapshot still survives", async () => {
      const fetchStartedAt = Date.now() - 500
      await db.streams.put({ ...makeStream("stream_socket_diff"), _cachedAt: fetchStartedAt + 100 })

      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), fetchStartedAt)

      expect(await db.streams.get(["ws_1", "stream_socket_diff"])).toBeDefined()
    })

    it("a socket write during the fetch window that the snapshot contradicts is still healed by the snapshot", async () => {
      const fetchStartedAt = Date.now() - 500
      await db.streams.put({
        ...makeStream("stream_d1"),
        displayName: "Local socket name",
        _cachedAt: fetchStartedAt + 100,
      })

      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), fetchStartedAt)

      expect((await db.streams.get(["ws_1", "stream_d1"]))?.displayName).toBe("Stream stream_d1")
    })

    it("userPreferences does not false-diff on the seed-only sendMode field", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)

      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())

      expect((await db.userPreferences.get("ws_1"))?._cachedAt).toBe(1)
      expect((await db.userPreferences.get("ws_1")) as unknown as { sendMode?: string }).not.toHaveProperty("sendMode")
    })

    it("userPreferences does not false-diff on the server's per-request createdAt/updatedAt", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)

      const restamped = diffBootstrap()
      const later = new Date(Date.now() + 60_000).toISOString()
      restamped.userPreferences = { ...restamped.userPreferences, createdAt: later, updatedAt: later }
      await applyWorkspaceBootstrap("ws_1", restamped, Date.now())

      expect((await db.userPreferences.get("ws_1"))?._cachedAt).toBe(1)
    })

    it("reconnect apply's userPreferences does not false-diff on the server's per-request createdAt/updatedAt", async () => {
      await applyReconnectBootstrapBatch("ws_1", diffBootstrap(), new Map(), new Set(), new Set(), Date.now() - 5000)
      await stampCachedAt(1)

      const restamped = diffBootstrap()
      const later = new Date(Date.now() + 60_000).toISOString()
      restamped.userPreferences = { ...restamped.userPreferences, createdAt: later, updatedAt: later }
      await applyReconnectBootstrapBatch("ws_1", restamped, new Map(), new Set(), new Set(), Date.now())

      expect((await db.userPreferences.get("ws_1"))?._cachedAt).toBe(1)
    })

    it("archived roots ride the single diffed streams write", async () => {
      const archivedRoot = makeStream("stream_arch_diff", { archivedAt: "2026-01-01T00:00:00Z" })
      await db.streams.put({
        ...archivedRoot,
        lastMessagePreview: {
          authorId: "user_1",
          authorType: "user",
          content: "kept",
          createdAt: "2026-01-01T00:00:00Z",
        },
        _cachedAt: Date.now() - 90000,
      })

      await applyWorkspaceBootstrap("ws_1", diffBootstrap({ archivedStreams: [archivedRoot] }), Date.now() - 5000)
      await stampCachedAt(1)

      await applyWorkspaceBootstrap("ws_1", diffBootstrap({ archivedStreams: [archivedRoot] }), Date.now())

      const row = await db.streams.get(["ws_1", "stream_arch_diff"])
      expect(row?._cachedAt).toBe(1)
      expect(row?.lastMessagePreview?.content).toBe("kept")
    })

    it("unreadState is not rewritten when counters and touch maps are unchanged", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)

      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())

      expect((await db.unreadState.get("ws_1"))?._cachedAt).toBe(1)
    })

    it("reconnect apply writes no rows for an unchanged workspace snapshot", async () => {
      await applyReconnectBootstrapBatch("ws_1", diffBootstrap(), new Map(), new Set(), new Set(), Date.now() - 5000)
      await stampCachedAt(1)
      const before = await cachedAtSnapshot()

      await applyReconnectBootstrapBatch("ws_1", diffBootstrap(), new Map(), new Set(), new Set(), Date.now())

      expect(await cachedAtSnapshot()).toEqual(before)
    })

    async function warmThenOlderReconnect(reconnectOverrides: Partial<WorkspaceBootstrap>): Promise<void> {
      const warm = (): WorkspaceBootstrap =>
        diffBootstrap({
          streamReadState: {
            stream_d1: { lastReadEventId: "evt_9", lastReadSequence: "9", lastReadAt: "2026-01-02T00:00:00Z" },
          },
        })

      await applyWorkspaceBootstrap("ws_1", warm(), Date.now() - 5000)
      await stampCachedAt(1)
      const warmAppliedAt = Date.now()
      await applyWorkspaceBootstrap("ws_1", warm(), warmAppliedAt)

      await applyReconnectBootstrapBatch(
        "ws_1",
        diffBootstrap({ ...reconnectOverrides }),
        new Map(),
        new Set(),
        new Set(),
        warmAppliedAt - 1000
      )
    }

    it("a warm apply carrying an older frontier cannot regress a row the diff just confirmed", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)

      const fetchStartedAt = Date.now() - 1000
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())

      const stale = diffBootstrap({
        streamReadState: {
          stream_d1: { lastReadEventId: "evt_old", lastReadSequence: "2", lastReadAt: "2025-01-01T00:00:00Z" },
        },
      })
      await applyWorkspaceBootstrap("ws_1", stale, fetchStartedAt)

      expect((await db.streamReadState.get("ws_1:stream_d1"))?.lastReadSequence).toBe("3")
    })

    it("a reconnect carrying an older frontier cannot regress a row the diff just confirmed", async () => {
      await warmThenOlderReconnect({
        streamReadState: {
          stream_d1: { lastReadEventId: "evt_2", lastReadSequence: "2", lastReadAt: "2026-01-01T00:00:00Z" },
        },
      })

      expect((await db.streamReadState.get("ws_1:stream_d1"))?.lastReadSequence).toBe("9")
    })

    it("a reconnect carrying an older displayName cannot clobber a stream row the diff just confirmed", async () => {
      const base = diffBootstrap()
      await warmThenOlderReconnect({
        streams: base.streams.map((s) => (s.id === "stream_d1" ? { ...s, displayName: "Older Name" } : s)),
      })

      expect((await db.streams.get(["ws_1", "stream_d1"]))?.displayName).toBe("Stream stream_d1")
    })

    it("a reconnect carrying an older notificationLevel cannot clobber a membership row the diff just confirmed", async () => {
      await warmThenOlderReconnect({
        streamMemberships: [
          {
            streamId: "stream_d1",
            memberId: "member_1",
            notificationLevel: "mentions",
            joinedAt: "2026-01-01T00:00:00Z",
          },
        ],
      })

      expect((await db.streamMemberships.get("ws_1:stream_d1"))?.notificationLevel).toBeNull()
    })

    it("an identical re-apply emits no store publication", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)

      let notifications = 0
      const unsubscribe = subscribeWorkspaceCache("ws_1", () => {
        notifications += 1
      })
      const capture = new PerfCapture()
      armPerfCapture(capture)
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())
      unsubscribe()

      expect(notifications).toBe(0)
      expect(capture.snapshot().filter((s) => s.name === "bootstrap.storePublish")).toEqual([])
    })

    it("a changed row still publishes exactly once", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)

      const base = diffBootstrap()
      const changed = diffBootstrap({
        streams: base.streams.map((s) => (s.id === "stream_d1" ? { ...s, displayName: "Renamed" } : s)),
      })
      let notifications = 0
      const unsubscribe = subscribeWorkspaceCache("ws_1", () => {
        notifications += 1
      })
      await applyWorkspaceBootstrap("ws_1", changed, Date.now())
      unsubscribe()

      expect(notifications).toBe(1)
    })

    it("a bootstrap that drops a row publishes and replaces the cached bootstrap object", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      await stampCachedAt(1)

      const base = diffBootstrap()
      const dropped = diffBootstrap({
        streams: base.streams.filter((s) => s.id !== "stream_d2") as WorkspaceBootstrap["streams"],
      })
      let notifications = 0
      const unsubscribe = subscribeWorkspaceCache("ws_1", () => {
        notifications += 1
      })
      const applied = await applyWorkspaceBootstrap("ws_1", dropped, Date.now())
      unsubscribe()

      expect(notifications).toBe(1)
      expect(await db.streams.get(["ws_1", "stream_d2"])).toBeUndefined()
      // The value sync-engine's setQueryData gate consults: false here would
      // leave the swept stream in the cached bootstrap forever.
      expect(applied.anyChanged).toBe(true)
      expect(getCachedWorkspaceTables("ws_1").streams?.map((s) => s.id)).toEqual(["stream_d1"])
    })

    it("two unchanged applies keep the cached streams array reference", async () => {
      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now() - 5000)
      const first = getCachedWorkspaceTables("ws_1").streams

      await applyWorkspaceBootstrap("ws_1", diffBootstrap(), Date.now())

      expect(getCachedWorkspaceTables("ws_1").streams).toBe(first)
    })
  })
})

describe("mergeReconnectWorkspaceBootstrap", () => {
  it("overlays authoritative visible stream counts and membership onto the workspace snapshot", () => {
    const workspaceBootstrap = makeBootstrap({
      streams: [
        {
          id: "stream_visible",
          workspaceId: "ws_1",
          type: "channel",
          displayName: "Visible",
          slug: "visible",
          description: null,
          visibility: "public",
          parentStreamId: null,
          rootStreamId: null,
          companionMode: "off",
          companionPersonaId: null,
          createdBy: "user_1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          lastMessagePreview: null,
        },
      ],
      streamMemberships: [
        {
          streamId: "stream_visible",
          memberId: "user_1",
          notificationLevel: null,
          joinedAt: new Date().toISOString(),
        },
      ],
      streamReadState: {
        stream_visible: { lastReadEventId: "evt_old", lastReadSequence: "1", lastReadAt: null },
      },
      unreadCounts: { stream_visible: 5 },
      mentionCounts: { stream_visible: 2 },
      activityCounts: { stream_visible: 5 },
      unreadActivityCount: 5,
    })

    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap,
      successfulStreamBootstraps: new Map([
        [
          "stream_visible",
          makeStreamBootstrap("stream_visible", {
            membership: {
              streamId: "stream_visible",
              memberId: "user_1",
              notificationLevel: "activity",
              joinedAt: new Date().toISOString(),
            },
            readState: { lastReadEventId: "evt_new", lastReadSequence: "2", lastReadAt: null },
            unreadCount: 1,
            mentionCount: 1,
            activityCount: 1,
          }),
        ],
      ]),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
    })

    expect(merged.unreadCounts.stream_visible).toBe(1)
    expect(merged.streamReadState?.stream_visible?.lastReadEventId).toBe("evt_new")
  })

  it("never promotes an archived local row into the active streams list, even when locally fresher", () => {
    const fetchStartedAt = Date.now() - 1000
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({ streams: [] }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [
        { ...makeStream("stream_archived_fresh", { archivedAt: new Date().toISOString() }), _cachedAt: Date.now() },
        { ...makeStream("stream_active_fresh"), _cachedAt: Date.now() },
      ],
      localMemberships: [],
      localReadStates: [],
      fetchStartedAt,
    })

    expect(merged.streams.map((s) => s.id)).toEqual(["stream_active_fresh"])
  })

  it("should keep a shared copy's origin when a locally fresher row is promoted", () => {
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({ streams: [] }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [{ ...makeStream("stream_copy", { originWorkspaceId: "ws_host" }), _cachedAt: Date.now() }],
      localMemberships: [],
      localReadStates: [],
      fetchStartedAt: Date.now() - 1000,
    })

    expect(merged.streams.map((s) => [s.id, s.originWorkspaceId])).toEqual([["stream_copy", "ws_host"]])
  })

  it("preserves prior local state for visible streams that fail reconnect bootstrap", () => {
    const workspaceBootstrap = makeBootstrap({
      streams: [],
      streamMemberships: [],
      streamReadState: {},
      unreadCounts: {},
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      mutedStreamIds: [],
    })

    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap,
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(["stream_failed"]),
      terminalStreamIds: new Set(),
      localStreams: [
        {
          id: "stream_failed",
          workspaceId: "ws_1",
          type: "channel",
          displayName: "Cached failed stream",
          slug: "failed",
          description: null,
          visibility: "public",
          parentStreamId: null,
          rootStreamId: null,
          companionMode: "off",
          companionPersonaId: null,
          createdBy: "user_1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          lastMessagePreview: null,
          _cachedAt: Date.now(),
        },
      ],
      localMemberships: [
        {
          id: "ws_1:stream_failed",
          workspaceId: "ws_1",
          streamId: "stream_failed",
          memberId: "user_1",
          notificationLevel: null,
          joinedAt: new Date().toISOString(),
          _cachedAt: Date.now(),
        },
      ],
      localReadStates: [
        {
          id: "ws_1:stream_failed",
          workspaceId: "ws_1",
          streamId: "stream_failed",
          lastReadEventId: "evt_cached",
          lastReadSequence: "77",
          lastReadAt: null,
          _cachedAt: Date.now(),
        },
      ],
      localUnreadState: {
        id: "ws_1",
        workspaceId: "ws_1",
        unreadCounts: { stream_failed: 3 },
        mentionCounts: { stream_failed: 1 },
        activityCounts: { stream_failed: 2 },
        unreadActivityCount: 2,
        unreadActivities: [],
        mutedStreamIds: ["stream_failed"],
        _cachedAt: Date.now(),
      },
    })

    expect(merged.streams.map((stream) => stream.id)).toContain("stream_failed")
    // The board-card sequence frontier must survive the cached→bootstrap
    // conversion — dropping it silently degrades card rows to the time fallback.
    expect(merged.streamReadState?.stream_failed).toMatchObject({
      lastReadEventId: "evt_cached",
      lastReadSequence: "77",
    })
    expect(merged.unreadCounts.stream_failed).toBe(3)
    expect(merged.mutedStreamIds).toContain("stream_failed")
  })

  it("removes terminal visible streams from the merged snapshot and sidebar state", () => {
    const workspaceBootstrap = makeBootstrap({
      streams: [
        {
          id: "stream_terminal",
          workspaceId: "ws_1",
          type: "channel",
          displayName: "Terminal",
          slug: "terminal",
          description: null,
          visibility: "private",
          parentStreamId: null,
          rootStreamId: null,
          companionMode: "off",
          companionPersonaId: null,
          createdBy: "user_1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          lastMessagePreview: null,
        },
      ],
      streamMemberships: [
        {
          streamId: "stream_terminal",
          memberId: "user_1",
          notificationLevel: "muted",
          joinedAt: new Date().toISOString(),
        },
      ],
      unreadCounts: { stream_terminal: 3 },
      mentionCounts: { stream_terminal: 1 },
      activityCounts: { stream_terminal: 2 },
      unreadActivityCount: 2,
      unreadActivities: [],
      mutedStreamIds: ["stream_terminal"],
    })

    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap,
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(["stream_terminal"]),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
    })

    expect(merged.streams.map((stream) => stream.id)).not.toContain("stream_terminal")
    expect(merged.streamMemberships.map((membership) => membership.streamId)).not.toContain("stream_terminal")
    expect(merged.unreadCounts).not.toHaveProperty("stream_terminal")
    expect(merged.mentionCounts).not.toHaveProperty("stream_terminal")
    expect(merged.activityCounts).not.toHaveProperty("stream_terminal")
    expect(merged.unreadActivityCount).toBe(0)
    expect(merged.mutedStreamIds).not.toContain("stream_terminal")
  })

  it("recomputes mutedStreamIds from successful visible stream memberships", () => {
    const workspaceBootstrap = makeBootstrap({
      streams: [
        {
          id: "stream_unmuted",
          workspaceId: "ws_1",
          type: "channel",
          displayName: "Unmuted",
          slug: "unmuted",
          description: null,
          visibility: "public",
          parentStreamId: null,
          rootStreamId: null,
          companionMode: "off",
          companionPersonaId: null,
          createdBy: "user_1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          lastMessagePreview: null,
        },
        {
          id: "stream_muted",
          workspaceId: "ws_1",
          type: "channel",
          displayName: "Muted",
          slug: "muted",
          description: null,
          visibility: "public",
          parentStreamId: null,
          rootStreamId: null,
          companionMode: "off",
          companionPersonaId: null,
          createdBy: "user_1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          archivedAt: null,
          lastMessagePreview: null,
        },
      ],
      streamMemberships: [
        {
          streamId: "stream_unmuted",
          memberId: "user_1",
          notificationLevel: "muted",
          joinedAt: new Date().toISOString(),
        },
        {
          streamId: "stream_muted",
          memberId: "user_1",
          notificationLevel: null,
          joinedAt: new Date().toISOString(),
        },
      ],
      mutedStreamIds: ["stream_unmuted"],
    })

    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap,
      successfulStreamBootstraps: new Map([
        [
          "stream_unmuted",
          makeStreamBootstrap("stream_unmuted", {
            membership: {
              streamId: "stream_unmuted",
              memberId: "user_1",
              notificationLevel: null,
              joinedAt: new Date().toISOString(),
            },
          }),
        ],
        [
          "stream_muted",
          makeStreamBootstrap("stream_muted", {
            membership: {
              streamId: "stream_muted",
              memberId: "user_1",
              notificationLevel: "muted",
              joinedAt: new Date().toISOString(),
            },
          }),
        ],
      ]),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
    })

    expect(merged.mutedStreamIds).not.toContain("stream_unmuted")
    expect(merged.mutedStreamIds).toContain("stream_muted")
  })

  it("derives a thread's mute from its parent's level, and keeps the server's when the parent is uncached", () => {
    const member = (streamId: string, notificationLevel: StreamMember["notificationLevel"]): StreamMember => ({
      streamId,
      memberId: "user_1",
      notificationLevel,
      joinedAt: new Date().toISOString(),
    })
    const sidebar = (stream: Stream): StreamWithPreview => ({ ...stream, lastMessagePreview: null })
    const channel = makeStream("stream_channel")
    const thread = makeStream("stream_thread", { type: "thread", parentStreamId: "stream_channel" })
    const orphan = makeStream("stream_orphan", { type: "thread", parentStreamId: "stream_archived_root" })

    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({
        streams: [sidebar(channel), sidebar(thread), sidebar(orphan)],
        streamMemberships: [
          member("stream_channel", null),
          member("stream_thread", null),
          member("stream_orphan", null),
        ],
        mutedStreamIds: ["stream_orphan"],
      }),
      successfulStreamBootstraps: new Map([
        ["stream_channel", makeStreamBootstrap("stream_channel", { membership: member("stream_channel", "muted") })],
        [
          "stream_orphan",
          makeStreamBootstrap("stream_orphan", { stream: orphan, membership: member("stream_orphan", null) }),
        ],
      ]),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
    })

    expect(new Set(merged.mutedStreamIds)).toEqual(new Set(["stream_channel", "stream_thread", "stream_orphan"]))
  })

  it("keeps a locally-fresh standalone read-state row over the server snapshot and drops terminal streams", () => {
    const fetchStartedAt = Date.now() - 500
    const workspaceBootstrap = makeBootstrap({
      streamReadState: {
        stream_server: { lastReadEventId: "evt_server", lastReadSequence: "10", lastReadAt: null },
        stream_touched: { lastReadEventId: "evt_stale", lastReadSequence: "5", lastReadAt: null },
        stream_terminal: { lastReadEventId: "evt_gone", lastReadSequence: "1", lastReadAt: null },
      },
    })

    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap,
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(["stream_terminal"]),
      localStreams: [],
      localMemberships: [],
      localReadStates: [
        {
          id: "ws_1:stream_touched",
          workspaceId: "ws_1",
          streamId: "stream_touched",
          lastReadEventId: "evt_local",
          lastReadSequence: "20",
          lastReadAt: null,
          // Written during the fetch window — fresher than the snapshot.
          _cachedAt: fetchStartedAt + 100,
        },
      ],
      fetchStartedAt,
    })

    expect(merged.streamReadState?.stream_server?.lastReadEventId).toBe("evt_server")
    expect(merged.streamReadState?.stream_touched?.lastReadEventId).toBe("evt_local")
    expect(merged.streamReadState?.stream_touched?.lastReadSequence).toBe("20")
    expect(merged.streamReadState?.stream_terminal).toBeUndefined()
  })

  it("falls back to the server snapshot for a local read-state row older than the fetch window", () => {
    const fetchStartedAt = Date.now() - 500
    const workspaceBootstrap = makeBootstrap({
      streamReadState: {
        stream_1: { lastReadEventId: "evt_server", lastReadSequence: "10", lastReadAt: null },
      },
    })

    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap,
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [],
      localMemberships: [],
      localReadStates: [
        {
          id: "ws_1:stream_1",
          workspaceId: "ws_1",
          streamId: "stream_1",
          lastReadEventId: "evt_ancient",
          lastReadSequence: "1",
          lastReadAt: null,
          _cachedAt: fetchStartedAt - 1000,
        },
      ],
      fetchStartedAt,
    })

    expect(merged.streamReadState?.stream_1?.lastReadEventId).toBe("evt_server")
  })

  it("propagates an omitted streamReadState map rather than fabricating an authoritative empty one", () => {
    const fetchStartedAt = Date.now() - 500
    // makeBootstrap() omits streamReadState — old server / cached payload.
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap(),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(["stream_stale"]),
      terminalStreamIds: new Set(["stream_terminal"]),
      localStreams: [],
      localMemberships: [],
      localReadStates: [
        {
          id: "ws_1:stream_fresh",
          workspaceId: "ws_1",
          streamId: "stream_fresh",
          lastReadEventId: "evt_local",
          lastReadSequence: "20",
          lastReadAt: null,
          // Touched during the fetch window — would override a present map.
          _cachedAt: fetchStartedAt + 100,
        },
      ],
      fetchStartedAt,
    })

    // The omission must survive the merge: a fabricated `{}` would read as
    // "authoritative empty" downstream and sweep every standalone IDB row.
    expect(merged.streamReadState).toBeUndefined()
  })

  it("keeps a present empty streamReadState map authoritative (explicit {} stays present)", () => {
    const fetchStartedAt = Date.now() - 500
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({ streamReadState: {} }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [],
      localMemberships: [],
      localReadStates: [
        {
          id: "ws_1:stream_old",
          workspaceId: "ws_1",
          streamId: "stream_old",
          lastReadEventId: "evt_local",
          lastReadSequence: "5",
          lastReadAt: null,
          // Older than the fetch window — the authoritative empty snapshot wins.
          _cachedAt: fetchStartedAt - 1000,
        },
      ],
      fetchStartedAt,
    })

    // Present (not undefined) and empty: the query cache carries the member
    // authority as-is. IDB rows are never swept on the map's authority —
    // omitted nonmember lazy rows survive the apply.
    expect(merged.streamReadState).toEqual({})
  })
})

function makeActorCopy(id: string, name: string, avatarEmoji: string | null = null): ActorCopy {
  return { id, workspaceId: "ws_1", originWorkspaceId: "ws_host", name, avatarEmoji }
}

function createTestSocket() {
  const handlers = new Map<string, Set<(payload: unknown) => unknown>>()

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
    emit(event: string, payload: unknown) {
      handlers.get(event)?.forEach((handler) => handler(payload))
    },
    async emitAsync(event: string, payload: unknown) {
      await Promise.all(Array.from(handlers.get(event) ?? [], (handler) => handler(payload)))
    },
  }
}

function makeWorkspaceUser() {
  return {
    id: "member_1",
    workspaceId: "ws_1",
    workosUserId: "workos_1",
    email: "kris@example.com",
    role: "owner" as const,
    slug: "kris",
    name: "Kris",
    description: null,
    avatarUrl: null,
    timezone: "Europe/Stockholm",
    locale: "en",
    pronouns: null,
    phone: null,
    githubUsername: null,
    statusEmoji: null,
    statusText: null,
    statusExpiresAt: null,
    statusPausesNotifications: false,
    notificationsPausedUntil: null,
    notificationsPausedIndefinitely: false,
    setupCompleted: true,
    joinedAt: new Date().toISOString(),
  }
}

describe("registerWorkspaceSocketHandlers", () => {
  beforeEach(async () => {
    await Promise.all([
      db.streams.clear(),
      db.actorCopies.clear(),
      db.streamMemberships.clear(),
      db.streamReadState.clear(),
      db.dmPeers.clear(),
      db.unreadState.clear(),
    ])
  })

  const handlerRefs = {
    getCurrentStreamId: () => undefined,
    getCurrentUser: () => ({ id: "workos_1" }),
    subscribeStream: vi.fn(),
    refreshWorkspace: vi.fn(),
  }

  it("should keep both results when two attachments of one message settle back to back", async () => {
    await db.events.clear()
    await db.events.put({
      id: "evt_clips",
      workspaceId: "ws_1",
      streamId: "stream_clips",
      sequence: "1",
      _sequenceNum: 1,
      eventType: "message_created",
      payload: {
        messageId: "msg_clips",
        attachments: [
          { id: "attach_a", processingStatus: "pending" },
          { id: "attach_b", processingStatus: "pending" },
        ],
      },
      actorId: "member_1",
      actorType: "user",
      createdAt: "2026-11-01T10:00:00.000Z",
      _cachedAt: 1,
    })
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", new QueryClient(), handlerRefs)
    const settled = (attachmentId: string) => ({
      workspaceId: "ws_1",
      attachmentId,
      processingStatus: "completed",
      streamId: "stream_clips",
      messageId: "msg_clips",
    })

    await Promise.all([
      emitAsync("attachment:transcoded", settled("attach_a")),
      emitAsync("attachment:transcoded", settled("attach_b")),
    ])

    const row = await db.events.get(["ws_1", "evt_clips"])
    expect((row?.payload as { attachments?: unknown }).attachments).toEqual([
      { id: "attach_a", processingStatus: "completed" },
      { id: "attach_b", processingStatus: "completed" },
    ])
    cleanup()
  })

  describe("workspace:icon_updated", () => {
    beforeEach(() => {
      stubImageDecoding()
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    async function receiveIcon(iconKey: string) {
      const queryClient = new QueryClient()
      const bootstrap = makeBootstrap()
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), bootstrap)
      await db.workspaces.put({ ...bootstrap.workspace, _cachedAt: Date.now() })
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
      emit("workspace:icon_updated", { workspaceId: "ws_1", iconKey })
      await vi.waitFor(() => expect(FakeImage.created).toHaveLength(2))
      const readKeys = async () => ({
        bootstrap: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.workspace.iconKey,
        stored: (await db.workspaces.get("ws_1"))?.iconKey,
      })
      return { queryClient, cleanup, readKeys }
    }

    it("should not write the new key while its tiles decode, then write it when they have", async () => {
      const { cleanup, readKeys } = await receiveIcon("avatars/ws_1/workspace/123")
      const whileDecoding = await readKeys()

      FakeImage.created.forEach((image) => image.finishDecode())

      await vi.waitFor(async () =>
        expect({ whileDecoding, decoded: await readKeys() }).toEqual({
          whileDecoding: { bootstrap: null, stored: null },
          decoded: { bootstrap: "avatars/ws_1/workspace/123", stored: "avatars/ws_1/workspace/123" },
        })
      )
      cleanup()
    })

    it("should keep the icon removed when an earlier upload's tiles finish decoding after the removal", async () => {
      const { queryClient, cleanup, readKeys } = await receiveIcon("avatars/ws_1/workspace/789")
      await applyWorkspaceIdentity(queryClient, "ws_1", { iconKey: null })

      FakeImage.created.forEach((image) => image.finishDecode())
      await Promise.all(FakeImage.created.map((image) => image.decode()))
      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(await readKeys()).toEqual({ bootstrap: null, stored: null })
      cleanup()
    })

    it("should write the new key when a tile fails to load", async () => {
      const { cleanup, readKeys } = await receiveIcon("avatars/ws_1/workspace/456")

      FakeImage.created[0].failDecode()
      FakeImage.created[1].finishDecode()

      await vi.waitFor(async () =>
        expect(await readKeys()).toEqual({
          bootstrap: "avatars/ws_1/workspace/456",
          stored: "avatars/ws_1/workspace/456",
        })
      )
      cleanup()
    })

    it("should write the new key to the bootstrap cache, the workspace list and the stored row when workspace:icon_updated arrives", async () => {
      stubImageLoading()
      const queryClient = new QueryClient()
      const bootstrap = makeBootstrap()
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), bootstrap)
      queryClient.setQueryData(workspaceKeys.list(), {
        workspaces: [bootstrap.workspace, { ...bootstrap.workspace, id: "ws_other" }],
        pendingInvitations: [],
        canCreateWorkspace: true,
      })
      await db.workspaces.put({ ...bootstrap.workspace, _cachedAt: Date.now() })
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      emit("workspace:icon_updated", { workspaceId: "ws_1", iconKey: "avatars/ws_1/workspace/123" })

      await vi.waitFor(async () =>
        expect({
          bootstrap: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.workspace.iconKey,
          list: queryClient
            .getQueryData<{ workspaces: { id: string; iconKey?: string | null }[] }>(workspaceKeys.list())
            ?.workspaces.map((w) => [w.id, w.iconKey ?? null]),
          stored: (await db.workspaces.get("ws_1"))?.iconKey,
        }).toEqual({
          bootstrap: "avatars/ws_1/workspace/123",
          list: [
            ["ws_1", "avatars/ws_1/workspace/123"],
            ["ws_other", null],
          ],
          stored: "avatars/ws_1/workspace/123",
        })
      )
      cleanup()
    })
  })

  describe("workspace:other_workspace_updated", () => {
    const initech = { id: "ws_initech", name: "Initech", iconKey: null }
    const globex = { id: "ws_globex", name: "Globex", iconKey: null }
    const renamedGlobex = { id: "ws_globex", name: "Globex Corp", iconKey: "avatars/ws_globex/workspace/123" }

    beforeEach(() => {
      stubImageDecoding()
    })

    afterEach(async () => {
      vi.unstubAllGlobals()
      await db.workspaceMetadata.clear()
    })

    const readStored = async () => (await db.workspaceMetadata.get("ws_1"))?.otherWorkspaces

    function storeMetadata(otherWorkspaces: ConnectedWorkspace[]) {
      return db.workspaceMetadata.put({
        id: "ws_1",
        workspaceId: "ws_1",
        emojis: [],
        emojiWeights: {},
        commands: [],
        otherWorkspaces,
        _cachedAt: 1,
      })
    }

    it("should replace the partner in the stored metadata once its icon has decoded", async () => {
      await storeMetadata([globex, initech])
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", new QueryClient(), handlerRefs)

      emit("workspace:other_workspace_updated", { workspaceId: "ws_1", otherWorkspace: renamedGlobex })
      await vi.waitFor(() => expect(FakeImage.created).toHaveLength(1))
      const whileDecoding = await readStored()
      FakeImage.created[0].finishDecode()

      await vi.waitFor(async () =>
        expect({ whileDecoding, decoded: await readStored() }).toEqual({
          whileDecoding: [globex, initech],
          decoded: [renamedGlobex, initech],
        })
      )
      cleanup()
    })

    it("should add a partner the workspace did not know when one arrives without an icon", async () => {
      await storeMetadata([initech])
      const { socket, emitAsync } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", new QueryClient(), handlerRefs)

      await emitAsync("workspace:other_workspace_updated", { workspaceId: "ws_1", otherWorkspace: globex })

      expect(await readStored()).toEqual([initech, globex])
      cleanup()
    })

    it("should refetch the workspace bootstrap when a partner arrives before any bootstrap was stored", async () => {
      const queryClient = new QueryClient()
      const invalidate = vi.spyOn(queryClient, "invalidateQueries")
      const { socket, emitAsync } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      await emitAsync("workspace:other_workspace_updated", { workspaceId: "ws_1", otherWorkspace: globex })

      expect({ stored: await db.workspaceMetadata.get("ws_1"), calls: invalidate.mock.calls }).toEqual({
        stored: undefined,
        calls: [[{ queryKey: workspaceKeys.bootstrap("ws_1") }]],
      })
      cleanup()
    })
  })

  it("revision-orders stream title events and ignores another workspace", async () => {
    const queryClient = new QueryClient()
    const current = makeStream("stream_title", {
      displayName: "revision two",
      displayNameSource: "explicit",
      displayNameRevision: 2,
    })
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ streams: [{ ...current, lastMessagePreview: null }] })
    )
    await db.streams.put({ ...current, _cachedAt: Date.now() })
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    const title = () =>
      queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streams[0]?.displayName
    emit("stream:display_name_updated", {
      workspaceId: "ws_1",
      streamId: current.id,
      displayName: "lower",
      source: "generated",
      revision: 1,
    })
    expect(title()).toBe("revision two")
    emit("stream:display_name_updated", { workspaceId: "ws_1", streamId: current.id, displayName: "missing" })
    expect(title()).toBe("revision two")
    emit("stream:display_name_updated", {
      workspaceId: "ws_other",
      streamId: current.id,
      displayName: "foreign",
      source: "explicit",
      revision: 3,
    })
    expect(title()).toBe("revision two")
    emit("stream:display_name_updated", {
      workspaceId: "ws_1",
      streamId: current.id,
      displayName: "equal",
      source: "explicit",
      revision: 2,
    })
    expect(title()).toBe("equal")
    emit("stream:display_name_updated", {
      workspaceId: "ws_1",
      streamId: current.id,
      displayName: "newer",
      source: "generated",
      revision: 3,
    })
    expect(title()).toBe("newer")
    await vi.waitFor(async () => expect((await db.streams.get(["ws_1", current.id]))?.displayName).toBe("newer"))
    cleanup()
  })

  it("applies live message counts in revision order, so a late lower count never rolls the card back", async () => {
    const queryClient = new QueryClient()
    const current = makeStream("stream_count", { messageCount: 10, messageCountRevision: 10 })
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ streams: [{ ...current, lastMessagePreview: null }] })
    )
    await db.streams.put({ ...current, _cachedAt: Date.now() })
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:message_count", {
      workspaceId: "ws_1",
      streamId: current.id,
      messageCount: 12,
      messageCountRevision: 12,
    })
    emit("stream:message_count", {
      workspaceId: "ws_1",
      streamId: current.id,
      messageCount: 11,
      messageCountRevision: 11,
    })
    emit("stream:message_count", {
      workspaceId: "ws_other",
      streamId: current.id,
      messageCount: 99,
      messageCountRevision: 99,
    })

    expect(
      queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streams[0]?.messageCount
    ).toBe(12)
    await vi.waitFor(async () => expect((await db.streams.get(["ws_1", current.id]))?.messageCount).toBe(12))
    cleanup()
  })

  it("should keep the newest revision of a Connect row and ignore another workspace's when stream_connection:updated arrives", async () => {
    await db.streamConnections.clear()
    const accepted: StreamConnection = {
      id: "strconn_1",
      role: "host",
      state: "active",
      revision: 2,
      streamId: "stream_shared",
      remoteWorkspaceId: "ws_partner",
      remoteWorkspaceName: "Partner",
      remoteWorkspaceIconKey: null,
      partnerVisibility: "public",
      invitedBy: "member_1",
      acceptedBy: null,
      expiresAt: "2026-10-08T00:00:00.000Z",
    }
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", new QueryClient(), handlerRefs)

    const update = (workspaceId: string, connection: StreamConnection) =>
      emitAsync("stream_connection:updated", { workspaceId, streamId: connection.streamId, connection })
    await update("ws_1", accepted)
    await update("ws_1", { ...accepted, state: "invited", revision: 1, remoteWorkspaceId: null })
    await update("ws_other", { ...accepted, state: "revoked", revision: 3 })

    expect(await db.streamConnections.toArray()).toEqual([
      { ...accepted, workspaceId: "ws_1", _cachedAt: expect.any(Number) },
    ])
    cleanup()
  })

  it("should refetch a cached stream bootstrap when stream:updated changes its disconnectedAt, and only then", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const host = { id: "ws_host", name: "Acme", iconKey: null }
    const shared = makeStreamBootstrap("stream_copy", { connectedWorkspaces: [host] })
    const disconnectedAt = "2026-10-05T07:00:00.000Z"
    const queryFn = vi.fn(async () => ({
      ...shared,
      stream: { ...shared.stream, disconnectedAt },
      connectedWorkspaces: [],
    }))
    queryClient.setQueryDefaults(streamKeys.bootstrap("ws_1", "stream_copy"), { queryFn })
    queryClient.setQueryData(streamKeys.bootstrap("ws_1", "stream_copy"), shared)
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    const update = (stream: Stream) => emitAsync("stream:updated", { workspaceId: "ws_1", streamId: stream.id, stream })
    await update({ ...shared.stream, description: "renamed elsewhere", disconnectedAt: null })
    const callsWhileShared = queryFn.mock.calls.length
    await update({ ...shared.stream, disconnectedAt })

    await vi.waitFor(() =>
      expect(
        queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "stream_copy"))?.connectedWorkspaces
      ).toEqual([])
    )
    expect({ callsWhileShared, calls: queryFn.mock.calls.length }).toEqual({ callsWhileShared: 0, calls: 1 })
    cleanup()
  })

  it("returns the revision-merged count from a reconnect whose snapshot is older than IndexedDB", async () => {
    const current = makeStream("stream_reconnect_count", { messageCount: 12, messageCountRevision: 12 })
    const fetchStartedAt = Date.now()
    await db.streams.put({ ...current, _cachedAt: fetchStartedAt - 1000 })
    const preview = {
      authorId: "usr_1",
      authorType: "user" as const,
      content: "hi",
      createdAt: "2026-09-01T00:00:00.000Z",
    }

    const { workspaceBootstrap } = await applyReconnectBootstrapBatch(
      "ws_1",
      makeBootstrap({
        streams: [{ ...current, messageCount: 9, messageCountRevision: 9, lastMessagePreview: preview }],
      }),
      new Map(),
      new Set(),
      new Set(),
      fetchStartedAt
    )

    const returned = workspaceBootstrap.streams.find((stream) => stream.id === current.id)
    expect({
      returned: { count: returned?.messageCount, preview: returned?.lastMessagePreview },
      stored: (await db.streams.get(["ws_1", current.id]))?.messageCount,
    }).toEqual({ returned: { count: 12, preview }, stored: 12 })
  })

  it("merges a delayed stream:created into cache and IndexedDB without regressing title fields", async () => {
    const queryClient = new QueryClient()
    const current = makeStream("stream_delayed_create", {
      displayName: "new title",
      displayNameSource: "explicit",
      displayNameRevision: 4,
      description: "old description",
    })
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ streams: [{ ...current, lastMessagePreview: null }] })
    )
    await db.streams.put({ ...current, _cachedAt: Date.now() })
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: current.id,
      stream: {
        ...current,
        displayName: "old title",
        displayNameSource: "generated",
        displayNameRevision: 2,
        description: "new description",
      },
    })

    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streams[0]
    expect(cached).toMatchObject({ displayName: "new title", displayNameRevision: 4, description: "new description" })
    await vi.waitFor(async () =>
      expect(await db.streams.get(["ws_1", current.id])).toMatchObject({
        displayName: "new title",
        displayNameRevision: 4,
        description: "new description",
      })
    )
    cleanup()
  })

  it("keeps a newer socket title when an older workspace bootstrap finishes later", async () => {
    const newer = makeStream("stream_delayed_bootstrap", {
      displayName: "socket title",
      displayNameSource: "explicit",
      displayNameRevision: 3,
      description: "before fetch",
    })
    await db.streams.put({ ...newer, workspaceId: "ws_1", _cachedAt: Date.now() })
    const stale = makeBootstrap({
      streams: [
        {
          ...newer,
          displayName: "stale bootstrap title",
          displayNameSource: "generated",
          displayNameRevision: 1,
          description: "from delayed fetch",
          lastMessagePreview: null,
        },
      ],
    })

    const { bootstrap } = await applyWorkspaceBootstrap("ws_1", stale, Date.now() - 1_000)

    expect(bootstrap.streams[0]).toMatchObject({
      displayName: "socket title",
      displayNameRevision: 3,
      description: "from delayed fetch",
    })
    expect(await db.streams.get(["ws_1", newer.id])).toMatchObject({
      displayName: "socket title",
      displayNameRevision: 3,
      description: "from delayed fetch",
    })
  })

  it("does not run the INV-53 saved/scheduled reconnect invalidations on registration", () => {
    // The workspace catch-up cursor replays the missed user-scoped saved/
    // scheduled entries through these same handlers, so registration never
    // blanket-invalidates those caches.
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket } = createTestSocket()

    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: savedKeys.all })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: scheduledKeys.all })
    cleanup()
  })

  it("applies a stream:read_messages snapshot to the overlay, counter, and frontier", async () => {
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 6 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: { stream_1: 10 },
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })

    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:read_messages", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      readMessageIds: ["msg_5", "msg_7"],
      lastReadEventId: "evt_4",
      lastReadSequence: "40",
      lastReadOrdinal: 4,
    })

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.readMessageIds?.stream_1).toEqual(["msg_5", "msg_7"])
      expect(state?.unreadCounts.stream_1).toBe(4) // 10 - 4 - 2
      const readState = await db.streamReadState.get("ws_1:stream_1")
      expect(readState?.lastReadSequence).toBe("40")
      expect(readState?.lastReadEventId).toBe("evt_4")
    })

    cleanup()
  })

  it("ignores a stream:read_messages for another workspace", async () => {
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 6 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: { stream_1: 10 },
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })

    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:read_messages", {
      workspaceId: "ws_other",
      authorId: "member_1",
      streamId: "stream_1",
      readMessageIds: ["msg_5"],
      lastReadEventId: "evt_4",
      lastReadSequence: "40",
      lastReadOrdinal: 4,
    })

    await new Promise((r) => setTimeout(r, 20))
    const state = await db.unreadState.get("ws_1")
    expect(state?.readMessageIds?.stream_1).toBeUndefined()
    expect(state?.unreadCounts.stream_1).toBe(6)
    cleanup()
  })

  describe("stream:read_all frontier propagation", () => {
    function seedUnreadState() {
      return db.unreadState.put({
        id: "ws_1",
        workspaceId: "ws_1",
        unreadCounts: { stream_1: 5 },
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        latestOrdinals: { stream_1: 10 },
        mutedStreamIds: [],
        _cachedAt: Date.now(),
      })
    }

    const FRONTIER = {
      streamId: "stream_1",
      lastReadEventId: "evt_10",
      lastReadSequence: "100",
      lastReadOrdinal: 10,
      lastReadAt: "2024-01-01T00:00:00.000Z",
    }

    it("applies the additive frontier snapshot to the bootstrap cache and IDB (second-device path)", async () => {
      await seedUnreadState()
      const queryClient = new QueryClient()
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      emit("stream:read_all", {
        workspaceId: "ws_1",
        authorId: "member_1",
        streamIds: ["stream_1"],
        reads: [{ streamId: "stream_1", lastReadOrdinal: 10 }],
        frontiers: [FRONTIER],
      })

      await vi.waitFor(async () => {
        const readState = await db.streamReadState.get("ws_1:stream_1")
        expect(readState?.lastReadEventId).toBe("evt_10")
        expect(readState?.lastReadSequence).toBe("100")
        // The bootstrap cache (the divider's reload source) reflects the
        // frontier — published only after the IDB transaction commits.
        const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
        expect(bootstrap?.streamReadState?.stream_1).toMatchObject({
          lastReadEventId: "evt_10",
          lastReadSequence: "100",
        })
      })
      cleanup()
    })

    it("advances a stale local frontier", async () => {
      await seedUnreadState()
      await db.streamReadState.put({
        id: "ws_1:stream_1",
        workspaceId: "ws_1",
        streamId: "stream_1",
        lastReadEventId: "evt_old",
        lastReadSequence: "50",
        lastReadAt: null,
        _cachedAt: Date.now(),
      })
      const queryClient = new QueryClient()
      queryClient.setQueryData(
        workspaceKeys.bootstrap("ws_1"),
        makeBootstrap({
          streamReadState: { stream_1: { lastReadEventId: "evt_old", lastReadSequence: "50", lastReadAt: null } },
        })
      )
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      emit("stream:read_all", {
        workspaceId: "ws_1",
        authorId: "member_1",
        streamIds: ["stream_1"],
        reads: [{ streamId: "stream_1", lastReadOrdinal: 10 }],
        frontiers: [FRONTIER],
      })

      await vi.waitFor(async () => {
        const readState = await db.streamReadState.get("ws_1:stream_1")
        expect(readState?.lastReadEventId).toBe("evt_10")
        expect(readState?.lastReadSequence).toBe("100")
        const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
        expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("100")
      })
      cleanup()
    })

    it("never regresses a higher local frontier", async () => {
      await seedUnreadState()
      await db.streamReadState.put({
        id: "ws_1:stream_1",
        workspaceId: "ws_1",
        streamId: "stream_1",
        lastReadEventId: "evt_ahead",
        lastReadSequence: "200",
        lastReadAt: null,
        _cachedAt: Date.now(),
      })
      const queryClient = new QueryClient()
      queryClient.setQueryData(
        workspaceKeys.bootstrap("ws_1"),
        makeBootstrap({
          streamReadState: { stream_1: { lastReadEventId: "evt_ahead", lastReadSequence: "200", lastReadAt: null } },
        })
      )
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      // Stale/replayed snapshot (sequence 100 < local 200).
      emit("stream:read_all", {
        workspaceId: "ws_1",
        authorId: "member_1",
        streamIds: ["stream_1"],
        reads: [{ streamId: "stream_1", lastReadOrdinal: 10 }],
        frontiers: [FRONTIER],
      })

      // The counter still clears, but the frontier must not move backward.
      await vi.waitFor(async () => {
        const state = await db.unreadState.get("ws_1")
        expect(state?.unreadCounts.stream_1).toBe(0)
      })
      await vi.waitFor(async () => {
        const readState = await db.streamReadState.get("ws_1:stream_1")
        expect(readState?.lastReadEventId).toBe("evt_ahead")
        expect(readState?.lastReadSequence).toBe("200")
        const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
        expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("200")
      })
      cleanup()
    })

    it("a legacy payload without frontiers leaves existing frontier rows untouched", async () => {
      await seedUnreadState()
      await db.streamReadState.put({
        id: "ws_1:stream_1",
        workspaceId: "ws_1",
        streamId: "stream_1",
        lastReadEventId: "evt_old",
        lastReadSequence: "50",
        lastReadAt: null,
        _cachedAt: Date.now(),
      })
      const queryClient = new QueryClient()
      queryClient.setQueryData(
        workspaceKeys.bootstrap("ws_1"),
        makeBootstrap({
          streamReadState: { stream_1: { lastReadEventId: "evt_old", lastReadSequence: "50", lastReadAt: null } },
        })
      )
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      // Legacy shape: no `frontiers` field — counter behavior only.
      emit("stream:read_all", {
        workspaceId: "ws_1",
        authorId: "member_1",
        streamIds: ["stream_1"],
        reads: [{ streamId: "stream_1", lastReadOrdinal: 10 }],
      })

      await vi.waitFor(async () => {
        const state = await db.unreadState.get("ws_1")
        expect(state?.unreadCounts.stream_1).toBe(0)
      })
      await vi.waitFor(async () => {
        const readState = await db.streamReadState.get("ws_1:stream_1")
        expect(readState?.lastReadEventId).toBe("evt_old")
        expect(readState?.lastReadSequence).toBe("50")
        const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
        expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("50")
      })
      cleanup()
    })
  })

  describe("stream:inbox_updated", () => {
    function seedUnreadState(inboxHeldStreamIds?: string[]) {
      return db.unreadState.put({
        id: "ws_1",
        workspaceId: "ws_1",
        unreadCounts: {},
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        latestOrdinals: {},
        mutedStreamIds: [],
        inboxHeldStreamIds,
        _cachedAt: Date.now(),
      })
    }

    it("adds streams to the held set when held is true", async () => {
      await seedUnreadState([])
      const queryClient = new QueryClient()
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      emit("stream:inbox_updated", {
        workspaceId: "ws_1",
        authorId: "member_1",
        streamIds: ["stream_1", "stream_2"],
        held: true,
      })

      await vi.waitFor(async () => {
        const state = await db.unreadState.get("ws_1")
        expect(state?.inboxHeldStreamIds).toEqual(expect.arrayContaining(["stream_1", "stream_2"]))
      })
      cleanup()
    })

    it("removes streams from the held set when held is false", async () => {
      await seedUnreadState(["stream_1", "stream_2"])
      const queryClient = new QueryClient()
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      emit("stream:inbox_updated", {
        workspaceId: "ws_1",
        authorId: "member_1",
        streamIds: ["stream_1"],
        held: false,
      })

      await vi.waitFor(async () => {
        const state = await db.unreadState.get("ws_1")
        expect(state?.inboxHeldStreamIds).toEqual(["stream_2"])
      })
      cleanup()
    })

    it("ignores a payload for another workspace", async () => {
      await seedUnreadState([])
      const queryClient = new QueryClient()
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      emit("stream:inbox_updated", {
        workspaceId: "ws_other",
        authorId: "member_1",
        streamIds: ["stream_1"],
        held: true,
      })

      await new Promise((r) => setTimeout(r, 20))
      const state = await db.unreadState.get("ws_1")
      expect(state?.inboxHeldStreamIds).toEqual([])
      cleanup()
    })
  })

  it("applies gate-dispatched saved/scheduled catch-up replays to IDB", async () => {
    // The coverage the engine-gated `refetchOnReconnect` is traded for: these
    // handlers register on the engine's event gate, so a catch-up replay
    // (gate.dispatch, never the raw socket) writes the rows through the same
    // code path as a live emit.
    await Promise.all([db.savedMessages.clear(), db.scheduledMessages.clear()])
    const queryClient = new QueryClient()
    const gate = new SocketEventGate("ws_1")
    const cleanup = registerWorkspaceSocketHandlers(gate, "ws_1", queryClient, handlerRefs)

    const now = new Date().toISOString()
    const saved: SavedMessageView = {
      id: "saved_replay",
      workspaceId: "ws_1",
      userId: "member_1",
      messageId: "msg_1",
      streamId: "stream_1",
      conversationId: null,
      status: "saved",
      title: null,
      note: null,
      remindAt: null,
      reminderSentAt: null,
      savedAt: now,
      statusChangedAt: now,
      message: null,
      unavailableReason: null,
    }
    const scheduled: ScheduledMessageView = {
      id: "sched_replay",
      workspaceId: "ws_1",
      userId: "member_1",
      streamId: "stream_1",
      parentMessageId: null,
      contentJson: { type: "doc", content: [] },
      contentMarkdown: "hello",
      attachmentIds: [],
      metadata: null,
      scheduledFor: now,
      status: "pending",
      sentMessageId: null,
      lastError: null,
      editActiveUntil: null,
      clientMessageId: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
      statusChangedAt: now,
    }

    await gate.dispatch("saved:upserted", { workspaceId: "ws_1", saved })
    await gate.dispatch("scheduled_message:upserted", { workspaceId: "ws_1", scheduled })

    // The handlers persist fire-and-forget, so poll IDB for the rows.
    await vi.waitFor(async () => {
      expect(await db.savedMessages.get("saved_replay")).toBeTruthy()
      expect(await db.scheduledMessages.get("sched_replay")).toBeTruthy()
    })

    cleanup()
    gate.dispose()
  })

  it("applies gate-dispatched label assignment catch-up replays to IDB", async () => {
    // The coverage labels' dropped `refetchOnReconnect` is traded for in
    // active mode: the label handlers register on the engine's event gate, so
    // a catch-up replay (gate.dispatch, never the raw socket) lands assignment
    // rows in IDB through the same code path as a live emit.
    await db.labelAssignments.clear()
    const queryClient = new QueryClient()
    const gate = new SocketEventGate("ws_1")
    const cleanup = registerWorkspaceSocketHandlers(gate, "ws_1", queryClient, handlerRefs)

    const assignment: LabelAssignment = {
      workspaceId: "ws_1",
      labelId: "label_1",
      resourceType: "stream",
      resourceId: "stream_1",
      actorType: "user",
      userId: "member_1",
      assignedAt: new Date().toISOString(),
    }
    const rowId = assignmentId("ws_1", "stream", "stream_1", "label_1", "member_1")

    await gate.dispatch("label:assigned", { workspaceId: "ws_1", targetUserId: null, assignment })
    // The handlers persist fire-and-forget, so poll IDB for the row.
    await vi.waitFor(async () => {
      expect(await db.labelAssignments.get(rowId)).toBeTruthy()
    })

    await gate.dispatch("label:unassigned", {
      workspaceId: "ws_1",
      targetUserId: null,
      labelId: "label_1",
      resourceType: "stream",
      resourceId: "stream_1",
      userId: "member_1",
    })
    await vi.waitFor(async () => {
      expect(await db.labelAssignments.get(rowId)).toBeUndefined()
    })

    cleanup()
    gate.dispose()
  })

  it("applies a gate-dispatched notification-level catch-up replay to IDB", async () => {
    // A mute/notify change made in another session reaches this one as either a
    // live emit or a catch-up replay (gate.dispatch); both share this handler.
    // It writes the new level into the streamMemberships mirror AND the derived
    // unreadState.mutedStreamIds set — the latter is what the sidebar / quick-
    // switcher / share badges actually render from, so both must move.
    const queryClient = new QueryClient()
    const gate = new SocketEventGate("ws_1")
    const cleanup = registerWorkspaceSocketHandlers(gate, "ws_1", queryClient, handlerRefs)

    await db.streamMemberships.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      memberId: "member_1",
      notificationLevel: null,
      joinedAt: new Date().toISOString(),
      _cachedAt: Date.now(),
    })
    await db.streams.put({
      id: "stream_1",
      workspaceId: "ws_1",
      type: "channel",
      displayName: "general",
      slug: "general",
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "member_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
      _cachedAt: Date.now(),
    })
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: {},
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })

    await gate.dispatch("stream:notification_level_updated", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      notificationLevel: "muted",
    })

    await vi.waitFor(async () => {
      expect((await db.streamMemberships.get("ws_1:stream_1"))?.notificationLevel).toBe("muted")
      // The badge source: muting the channel adds it to the muted set.
      expect((await db.unreadState.get("ws_1"))?.mutedStreamIds).toContain("stream_1")
    })

    // Unmuting (back to the channel default) removes it from the set again.
    await gate.dispatch("stream:notification_level_updated", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      notificationLevel: null,
    })

    await vi.waitFor(async () => {
      expect((await db.unreadState.get("ws_1"))?.mutedStreamIds).not.toContain("stream_1")
    })

    cleanup()
    gate.dispose()
  })

  it("moves a parent's mute onto the threads that inherit it, in IDB and the bootstrap cache", async () => {
    const queryClient = new QueryClient()
    const gate = new SocketEventGate("ws_1")
    const cleanup = registerWorkspaceSocketHandlers(gate, "ws_1", queryClient, handlerRefs)

    const channel = makeStream("stream_channel")
    const inheriting = makeStream("stream_inheriting", { type: "thread", parentStreamId: "stream_channel" })
    const ownLevel = makeStream("stream_own_level", { type: "thread", parentStreamId: "stream_channel" })
    const memberships: StreamMember[] = [
      { streamId: "stream_channel", memberId: "member_1", notificationLevel: null, joinedAt: new Date().toISOString() },
      {
        streamId: "stream_inheriting",
        memberId: "member_1",
        notificationLevel: null,
        joinedAt: new Date().toISOString(),
      },
      {
        streamId: "stream_own_level",
        memberId: "member_1",
        notificationLevel: "activity",
        joinedAt: new Date().toISOString(),
      },
    ]
    await db.streams.bulkPut([channel, inheriting, ownLevel].map((s) => ({ ...s, _cachedAt: Date.now() })))
    await db.streamMemberships.bulkPut(
      memberships.map((m) => ({ ...m, id: `ws_1:${m.streamId}`, workspaceId: "ws_1", _cachedAt: Date.now() }))
    )
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_inheriting: 2, stream_own_level: 1 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        streams: [channel, inheriting, ownLevel].map((s) => ({ ...s, lastMessagePreview: null })),
        streamMemberships: memberships,
        mutedStreamIds: [],
      })
    )

    const mutedSets = async () => ({
      idb: new Set((await db.unreadState.get("ws_1"))?.mutedStreamIds),
      cache: new Set(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.mutedStreamIds),
    })

    await gate.dispatch("stream:notification_level_updated", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_channel",
      notificationLevel: "muted",
    })
    await vi.waitFor(async () => {
      const muted = new Set(["stream_channel", "stream_inheriting"])
      expect(await mutedSets()).toEqual({ idb: muted, cache: muted })
    })

    await gate.dispatch("stream:notification_level_updated", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_channel",
      notificationLevel: null,
    })
    await vi.waitFor(async () => {
      expect(await mutedSets()).toEqual({ idb: new Set(), cache: new Set() })
    })

    cleanup()
    gate.dispose()
  })

  it("mutes a thread the viewer joins under a channel they muted", async () => {
    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    const channel = makeStream("stream_channel")
    const thread = makeStream("stream_thread", { type: "thread", parentStreamId: "stream_channel" })
    const channelMembership: StreamMember = {
      streamId: "stream_channel",
      memberId: "member_1",
      notificationLevel: "muted",
      joinedAt: new Date().toISOString(),
    }
    await db.streams.bulkPut([channel, thread].map((s) => ({ ...s, _cachedAt: Date.now() })))
    await db.streamMemberships.put({
      ...channelMembership,
      id: "ws_1:stream_channel",
      workspaceId: "ws_1",
      _cachedAt: Date.now(),
    })
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: {},
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: ["stream_channel"],
      _cachedAt: Date.now(),
    })
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [channel, thread].map((s) => ({ ...s, lastMessagePreview: null })),
        streamMemberships: [channelMembership],
        mutedStreamIds: ["stream_channel"],
      })
    )

    emit("stream:member_added", {
      workspaceId: "ws_1",
      streamId: "stream_thread",
      memberId: "member_1",
      stream: thread,
      event: { id: "evt_1", streamId: "stream_thread", eventType: "member_added" },
    })

    await vi.waitFor(async () => {
      const muted = new Set(["stream_channel", "stream_thread"])
      expect({
        idb: new Set((await db.unreadState.get("ws_1"))?.mutedStreamIds),
        cache: new Set(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.mutedStreamIds),
      }).toEqual({ idb: muted, cache: muted })
    })

    cleanup()
  })

  it("applies a gate-dispatched notification-level replay to the in-memory bootstrap caches", async () => {
    // Companion to the IDB test above. The same handler also moves the two
    // TanStack caches the UI reads in-memory, with no IDB round-trip or remount:
    // the workspace bootstrap's derived `mutedStreamIds` (what the sidebar /
    // quick-switcher / share badges render from) and the stream bootstrap's
    // `membership.notificationLevel` (the settings dialog's selected level).
    // setQueryData is synchronous inside the handler, so the caches are current
    // the moment dispatch resolves — no waitFor needed for these reads.
    const queryClient = new QueryClient()
    const gate = new SocketEventGate("ws_1")
    const cleanup = registerWorkspaceSocketHandlers(gate, "ws_1", queryClient, handlerRefs)

    const channel: StreamWithPreview = { ...makeStreamBootstrap("stream_1").stream, lastMessagePreview: null }
    const membership: StreamMember = {
      streamId: "stream_1",
      memberId: "member_1",
      notificationLevel: null,
      joinedAt: new Date().toISOString(),
    }
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ streams: [channel], streamMemberships: [membership], mutedStreamIds: [] })
    )
    queryClient.setQueryData(streamKeys.bootstrap("ws_1", "stream_1"), makeStreamBootstrap("stream_1", { membership }))

    await gate.dispatch("stream:notification_level_updated", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      notificationLevel: "muted",
    })

    const mutedWorkspace = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(mutedWorkspace?.mutedStreamIds).toContain("stream_1")
    expect(mutedWorkspace?.streamMemberships.find((m) => m.streamId === "stream_1")?.notificationLevel).toBe("muted")
    expect(
      queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "stream_1"))?.membership?.notificationLevel
    ).toBe("muted")

    // Unmuting (back to the channel default) reverses both caches in place.
    await gate.dispatch("stream:notification_level_updated", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      notificationLevel: null,
    })

    const unmutedWorkspace = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(unmutedWorkspace?.mutedStreamIds).not.toContain("stream_1")
    expect(unmutedWorkspace?.streamMemberships.find((m) => m.streamId === "stream_1")?.notificationLevel).toBeNull()
    expect(
      queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "stream_1"))?.membership?.notificationLevel
    ).toBeNull()

    cleanup()
    gate.dispose()
  })

  // The event is delivered to the memo's source stream room, not the workspace
  // room — but registration is per event type on the one workspace socket, so
  // the handler must still fire on the room-delivered payload.
  it("invalidates the memo search queries when a memo:created event lands", () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("memo:created", { workspaceId: "ws_1", streamId: "stream_1", memoId: "memo_1" })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: memoKeys.searches("ws_1") })
    cleanup()
  })

  it("ignores memo:created events from other workspaces", () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("memo:created", { workspaceId: "ws_other", streamId: "stream_1", memoId: "memo_1" })

    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: memoKeys.searches("ws_other") })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: memoKeys.searches("ws_1") })
    cleanup()
  })

  it("merges a conversation:updated for a cached card into the board IDB store (re-sorts live)", async () => {
    await db.conversations.clear()
    await db.conversations.put({
      id: "conv_1",
      workspaceId: "ws_1",
      conversation: { id: "conv_1", lastActivityAt: "2026-06-20T12:00:00.000Z" },
      openingMessage: null,
      recentMessages: [],
      totalReplies: 0,
      _lastActivityMs: Date.parse("2026-06-20T12:00:00.000Z"),
      _cachedAt: Date.now(),
    } as never)
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("conversation:updated", {
      workspaceId: "ws_1",
      conversation: { id: "conv_1", lastActivityAt: "2026-06-22T12:00:00.000Z" },
    })

    await vi.waitFor(async () => {
      const row = await db.conversations.get(["ws_1", "conv_1"])
      expect(row?._lastActivityMs).toBe(Date.parse("2026-06-22T12:00:00.000Z"))
    })
    // A cached card merges in place — no refetch of the board head.
    expect(invalidate).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: [...conversationKeys.all, "workspaceList", "ws_1"] })
    )
    cleanup()
  })

  it("refreshes the board head when a conversation:created arrives for an uncached card", async () => {
    await db.conversations.clear()
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("conversation:created", {
      workspaceId: "ws_1",
      conversation: { id: "conv_new", lastActivityAt: "2026-06-22T12:00:00.000Z" },
    })
    // The handler awaits the (async) IDB merge before deciding to invalidate, so
    // poll for the call rather than a single tick — one macrotask isn't enough
    // for the Dexie transaction to settle.
    for (let i = 0; i < 50 && invalidate.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    // The event carries the aggregate but not the message bodies, so a card we
    // don't have cached is hydrated by refetching the board head (stale-mark all,
    // refetch only active observers).
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: [...conversationKeys.all, "workspaceList", "ws_1"],
      refetchType: "active",
    })
    cleanup()
  })

  it("ignores conversation events from other workspaces", async () => {
    await db.conversations.clear()
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("conversation:created", {
      workspaceId: "ws_other",
      conversation: { id: "conv_x", lastActivityAt: "2026-06-22T12:00:00.000Z" },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(await db.conversations.get(["ws_1", "conv_x"])).toBeUndefined()
    expect(invalidate).not.toHaveBeenCalled()
    cleanup()
  })

  it("leaves both workspaces' copies of a conversation id and the hidden row untouched when another workspace's update and un-hide arrive", async () => {
    await db.conversations.clear()
    await db.boardHiddenConversations.clear()
    const cachedPost = (workspaceId: string, topicSummary: string) =>
      ({
        id: "conv_shared",
        workspaceId,
        conversation: { id: "conv_shared", topicSummary, lastActivityAt: "2026-06-20T12:00:00.000Z" },
        openingMessage: null,
        recentMessages: [],
        totalReplies: 0,
        _lastActivityMs: Date.parse("2026-06-20T12:00:00.000Z"),
        _cachedAt: 1000,
      }) as never
    await db.conversations.bulkPut([cachedPost("ws_1", "in ws_1"), cachedPost("ws_2", "in ws_2")])
    await db.boardHiddenConversations.put({ id: "conv_shared", workspaceId: "ws_1", hiddenAt: 500, _cachedAt: 1000 })
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("conversation:updated", {
      workspaceId: "ws_2",
      conversation: { id: "conv_shared", topicSummary: "renamed in ws_2", lastActivityAt: "2026-06-22T12:00:00.000Z" },
    })
    await emitAsync("board:conversation_hide_changed", {
      workspaceId: "ws_2",
      targetUserId: "usr_1",
      conversationId: "conv_shared",
      active: false,
    })

    expect({
      conversations: await db.conversations.toArray(),
      hidden: await db.boardHiddenConversations.toArray(),
    }).toEqual({
      conversations: [cachedPost("ws_1", "in ws_1"), cachedPost("ws_2", "in ws_2")],
      hidden: [{ id: "conv_shared", workspaceId: "ws_1", hiddenAt: 500, _cachedAt: 1000 }],
    })
    cleanup()
  })

  const invitationEventTypes = [
    "invitation:sent",
    "invitation:accepted",
    "invitation:revoked",
    "invitation:link-created",
    "invitation:link-claimed",
  ] as const

  it.each(invitationEventTypes)("invalidates the invitations list when %s lands", (eventType) => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit(eventType, { workspaceId: "ws_1", invitationId: "invite_1" })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: invitationKeys.list("ws_1") })
    cleanup()
  })

  it("ignores invitation events from other workspaces", () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("invitation:sent", { workspaceId: "ws_other", invitationId: "invite_1" })

    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: invitationKeys.list("ws_other") })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: invitationKeys.list("ws_1") })
    cleanup()
  })

  it("invalidates the invitations list on a gate-dispatched catch-up replay", async () => {
    // The coverage proof: in active mode the invitation handler registers on
    // the engine's event gate, so a catch-up replay (gate.dispatch, never the
    // raw socket) heals an open list through the same path as a live emit —
    // this is what lets another admin's invite/revoke reach a viewer who was
    // disconnected when it happened.
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const gate = new SocketEventGate("ws_1")
    const cleanup = registerWorkspaceSocketHandlers(gate, "ws_1", queryClient, handlerRefs)

    await gate.dispatch("invitation:revoked", { workspaceId: "ws_1", invitationId: "invite_1" })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: invitationKeys.list("ws_1") })
    cleanup()
    gate.dispose()
  })

  it("subscribes the creator when a new stream is created at runtime", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [],
        streamMemberships: [],
      })
    )

    const subscribeStream = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_new",
      stream: {
        id: "stream_new",
        workspaceId: "ws_1",
        type: "channel",
        displayName: "Engineering",
        slug: "engineering",
        description: null,
        visibility: "public",
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "off",
        companionPersonaId: null,
        createdBy: "member_1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
    })

    await Promise.resolve()

    expect(subscribeStream).toHaveBeenCalledWith("stream_new")
    expect(await db.streamMemberships.get("ws_1:stream_new")).toBeDefined()

    cleanup()
  })

  it("caches the creator's new doc without a local membership or a room subscription (both ride the host)", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ users: [makeWorkspaceUser()], streams: [], streamMemberships: [] })
    )

    const subscribeStream = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_doc",
      stream: makeStream("stream_doc", {
        type: "doc",
        visibility: "private",
        parentStreamId: "stream_host",
        rootStreamId: "stream_host",
        createdBy: "member_1",
      }),
    })

    await vi.waitFor(async () => expect(await db.streams.get(["ws_1", "stream_doc"])).toBeDefined())
    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect({
      cachedIds: cached?.streams.map((s) => s.id),
      memberships: cached?.streamMemberships,
      idbMembership: await db.streamMemberships.get("ws_1:stream_doc"),
    }).toEqual({ cachedIds: ["stream_doc"], memberships: [], idbMembership: undefined })
    expect(subscribeStream).not.toHaveBeenCalled()

    cleanup()
  })

  it("should cache another member's new private doc only when its host is already cached", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [{ ...makeStream("stream_host", { visibility: "private" }), lastMessagePreview: null }],
        streamMemberships: [],
      })
    )

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })
    const privateDoc = (id: string, hostId: string) =>
      makeStream(id, {
        type: "doc",
        visibility: "private",
        parentStreamId: hostId,
        rootStreamId: hostId,
        createdBy: "member_2",
      })

    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_doc_uncached_host",
      stream: privateDoc("stream_doc_uncached_host", "stream_uncached"),
    })
    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_doc",
      stream: privateDoc("stream_doc", "stream_host"),
    })

    await vi.waitFor(async () => expect(await db.streams.get(["ws_1", "stream_doc"])).toBeDefined())
    expect({
      cachedIds: queryClient
        .getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
        ?.streams.map((s) => s.id),
      idbUncachedHost: await db.streams.get(["ws_1", "stream_doc_uncached_host"]),
    }).toEqual({ cachedIds: ["stream_host", "stream_doc"], idbUncachedHost: undefined })

    cleanup()
  })

  it("should mark Meet Ariadne done when the creator's onboarding scratchpad is created on another device", async () => {
    await db.workspaceMetadata.put({
      id: "ws_1",
      workspaceId: "ws_1",
      emojis: [],
      emojiWeights: {},
      commands: [],
      _cachedAt: 1,
    })
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ users: [makeWorkspaceUser()], streams: [], streamMemberships: [], onboardingStreamId: null })
    )

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })

    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_meet",
      onboarding: true,
      stream: {
        id: "stream_meet",
        workspaceId: "ws_1",
        type: "scratchpad",
        displayName: null,
        slug: null,
        description: null,
        visibility: "private",
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "on",
        companionPersonaId: "persona_system_ariadne",
        createdBy: "member_1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
    })

    await Promise.resolve()

    await vi.waitFor(async () =>
      expect((await db.workspaceMetadata.get("ws_1"))?.onboardingStreamId).toBe("stream_meet")
    )

    cleanup()
  })

  it("excludes a persona-test scratchpad from the sidebar cache and IDB on live create", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ users: [makeWorkspaceUser()], streams: [], streamMemberships: [] })
    )

    const subscribeStream = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_persona_test",
      stream: {
        id: "stream_persona_test",
        workspaceId: "ws_1",
        type: "scratchpad",
        displayName: "Ariadne draft test",
        slug: null,
        description: null,
        visibility: "private",
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "on",
        companionPersonaId: "persona_system_ariadne",
        // The workbench marker — the creator would otherwise get it in the sidebar.
        purpose: "persona_test",
        createdBy: "member_1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
    })

    await Promise.resolve()

    // Not listed, not persisted, not subscribed — it is mounted directly by the
    // editor, which runs its own subscribe+bootstrap.
    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(cached?.streams.some((s) => s.id === "stream_persona_test")).toBe(false)
    expect(await db.streamMemberships.get("ws_1:stream_persona_test")).toBeUndefined()
    expect(await db.streams.get(["ws_1", "stream_persona_test"])).toBeUndefined()
    expect(subscribeStream).not.toHaveBeenCalledWith("stream_persona_test")

    cleanup()
  })

  it("ignores the creator's own stream:member_added for a persona-test stream (the second sidebar-add path)", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ users: [makeWorkspaceUser()], streams: [], streamMemberships: [] })
    )

    const subscribeStream = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    emit("stream:member_added", {
      workspaceId: "ws_1",
      streamId: "stream_persona_test",
      memberId: "member_1",
      stream: {
        id: "stream_persona_test",
        workspaceId: "ws_1",
        type: "scratchpad",
        displayName: "Ariadne draft test",
        slug: null,
        description: null,
        visibility: "private",
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "on",
        companionPersonaId: "persona_system_ariadne",
        purpose: "persona_test",
        createdBy: "member_1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
      event: { id: "evt_1", streamId: "stream_persona_test", eventType: "member_added" },
    })

    await Promise.resolve()

    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(cached?.streams.some((s) => s.id === "stream_persona_test")).toBe(false)
    expect(cached?.streamMemberships.some((m) => m.streamId === "stream_persona_test")).toBe(false)
    expect(await db.streams.get(["ws_1", "stream_persona_test"])).toBeUndefined()
    expect(subscribeStream).not.toHaveBeenCalledWith("stream_persona_test")

    cleanup()
  })

  it("patches only the user layer on feature_flags:updated, leaving the workspace layer intact", () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ featureFlags: { workspace: { calls: "off" }, user: {} } })
    )

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })

    emit("feature_flags:updated", {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      overrides: { newComposer: "on" },
    })

    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(cached?.featureFlags).toEqual({ workspace: { calls: "off" }, user: { newComposer: "on" } })

    cleanup()
  })

  it("patches only the workspace layer on feature_flags:workspace_updated, leaving the user layer intact", () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ featureFlags: { workspace: {}, user: { newComposer: "on" } } })
    )

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })

    emit("feature_flags:workspace_updated", {
      workspaceId: "ws_1",
      overrides: { calls: "off" },
    })

    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(cached?.featureFlags).toEqual({ workspace: { calls: "off" }, user: { newComposer: "on" } })

    cleanup()
  })

  it("writes the patched layers back to the persisted metadata row so a warm restart repaints the live value", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ featureFlags: { workspace: {}, user: {} } })
    )
    await db.workspaceMetadata.put({
      id: "ws_1",
      workspaceId: "ws_1",
      emojis: [],
      emojiWeights: {},
      commands: [],
      featureFlags: { workspace: {}, user: {} },
      _cachedAt: 1,
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })

    emit("feature_flags:workspace_updated", { workspaceId: "ws_1", overrides: { calls: "off" } })

    await vi.waitFor(async () => {
      const persisted = await db.workspaceMetadata.get("ws_1")
      expect(persisted?.featureFlags).toEqual({ workspace: { calls: "off" }, user: {} })
    })

    cleanup()
    await db.workspaceMetadata.clear()
  })

  it("adds a created custom emoji once, ignores another workspace's, removes it on delete, and adds an imported batch", async () => {
    const parrot: EmojiEntry = {
      shortcode: "party_parrot",
      emoji: ":party_parrot:",
      type: "custom",
      group: "custom",
      order: 0,
      aliases: ["party_parrot"],
      keywords: [],
      id: "custom_emoji_test1",
      imageUrl: "/api/workspaces/ws_1/emojis/custom/custom_emoji_test1.webp",
    }
    const smile: EmojiEntry = {
      shortcode: "smile",
      emoji: "😄",
      type: "native",
      group: "smileys",
      order: 0,
      aliases: ["smile"],
    }
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap({ emojis: [smile] }))
    await db.workspaceMetadata.put({
      id: "ws_1",
      workspaceId: "ws_1",
      emojis: [smile],
      emojiWeights: {},
      commands: [],
      _cachedAt: 1,
    })
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })
    const cached = async () => ({
      bootstrap: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.emojis,
      metadata: (await db.workspaceMetadata.get("ws_1"))?.emojis,
    })

    emit("emoji:created", { workspaceId: "ws_1", emoji: parrot })
    emit("emoji:created", { workspaceId: "ws_1", emoji: parrot })
    emit("emoji:created", { workspaceId: "ws_other", emoji: { ...parrot, id: "custom_emoji_other" } })
    await vi.waitFor(async () => {
      expect(await cached()).toEqual({ bootstrap: [smile, parrot], metadata: [smile, parrot] })
    })

    emit("emoji:deleted", { workspaceId: "ws_other", emojiId: parrot.id, shortcode: parrot.shortcode })
    emit("emoji:deleted", { workspaceId: "ws_1", emojiId: parrot.id, shortcode: parrot.shortcode })
    await vi.waitFor(async () => {
      expect(await cached()).toEqual({ bootstrap: [smile], metadata: [smile] })
    })

    const wave: EmojiEntry = { ...parrot, shortcode: "blob_wave", aliases: ["blob_wave"], id: "custom_emoji_test2" }
    emit("emoji:imported", { workspaceId: "ws_other", emojis: [{ ...parrot, id: "custom_emoji_other" }] })
    emit("emoji:imported", { workspaceId: "ws_1", emojis: [parrot, wave] })
    await vi.waitFor(async () => {
      expect(await cached()).toEqual({ bootstrap: [smile, parrot, wave], metadata: [smile, parrot, wave] })
    })

    cleanup()
    await db.workspaceMetadata.clear()
  })

  it("promotes newly created DMs for recipients without waiting for a workspace refetch", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [
          makeWorkspaceUser(),
          {
            id: "member_2",
            workspaceId: "ws_1",
            workosUserId: "workos_2",
            email: "invitee@example.com",
            role: "member",
            slug: "invitee",
            name: "Invitee",
            description: null,
            avatarUrl: null,
            timezone: "Europe/Stockholm",
            locale: "en",
            pronouns: null,
            phone: null,
            githubUsername: null,
            statusEmoji: null,
            statusText: null,
            statusExpiresAt: null,
            statusPausesNotifications: false,
            notificationsPausedUntil: null,
            notificationsPausedIndefinitely: false,
            setupCompleted: true,
            joinedAt: new Date().toISOString(),
          },
        ],
        streams: [],
        streamMemberships: [],
        dmPeers: [],
      })
    )

    const subscribeStream = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_dm_1",
      dmUserIds: ["member_1", "member_2"],
      stream: {
        id: "stream_dm_1",
        workspaceId: "ws_1",
        type: "dm",
        displayName: null,
        slug: null,
        description: null,
        visibility: "private",
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "off",
        companionPersonaId: null,
        createdBy: "member_2",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(subscribeStream).toHaveBeenCalledWith("stream_dm_1")
    expect(await db.streams.get(["ws_1", "stream_dm_1"])).toMatchObject({
      id: "stream_dm_1",
      type: "dm",
      displayName: "Invitee",
    })
    expect(await db.streamMemberships.get("ws_1:stream_dm_1")).toMatchObject({
      streamId: "stream_dm_1",
      memberId: "member_1",
    })
    expect(await db.dmPeers.get("ws_1:stream_dm_1")).toMatchObject({
      streamId: "stream_dm_1",
      userId: "member_2",
    })

    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streams).toContainEqual(expect.objectContaining({ id: "stream_dm_1", displayName: "Invitee" }))
    expect(bootstrap?.streamMemberships).toContainEqual(expect.objectContaining({ streamId: "stream_dm_1" }))
    expect(bootstrap?.dmPeers).toContainEqual(expect.objectContaining({ streamId: "stream_dm_1", userId: "member_2" }))

    cleanup()
  })

  it("upserts carried bot metadata when a bot joins a stream (personal bots are outside other members' rosters)", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ users: [makeWorkspaceUser()], streams: [], streamMemberships: [], bots: [] })
    )

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })

    const bot = {
      id: "bot_friend",
      workspaceId: "ws_1",
      type: "personal",
      ownerUserId: "member_2",
      traits: [],
      slug: "kris-bot",
      name: "Kris's Bot",
      description: null,
      avatarEmoji: null,
      avatarUrl: null,
      archivedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    emit("stream:member_added", {
      workspaceId: "ws_1",
      streamId: "stream_dm_bot",
      memberId: "bot_friend",
      stream: {
        id: "stream_dm_bot",
        workspaceId: "ws_1",
        type: "dm",
        displayName: null,
        slug: null,
        description: null,
        visibility: "private",
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "off",
        companionPersonaId: null,
        createdBy: "member_2",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
      event: { id: "evt_bot", streamId: "stream_dm_bot", eventType: "member_added", actorType: "bot" },
      bot,
    })

    await Promise.resolve()

    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(cached?.bots).toContainEqual(expect.objectContaining({ id: "bot_friend", name: "Kris's Bot" }))
    expect(await db.bots.get("bot_friend")).toMatchObject({ id: "bot_friend", name: "Kris's Bot" })

    cleanup()
  })

  it("upserts a host actor copy into the bootstrap cache and Dexie when actor_copy:upserted arrives", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ actorCopies: [makeActorCopy("persona_host", "Old Name")] })
    )
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("actor_copy:upserted", {
      workspaceId: "ws_1",
      actorCopy: makeActorCopy("persona_host", "New Name", "🧵"),
    })
    await emitAsync("actor_copy:upserted", {
      workspaceId: "ws_1",
      actorCopy: makeActorCopy("bot_host", "Host Bot"),
    })

    expect({
      cached: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.actorCopies,
      stored: (await db.actorCopies.toArray())
        .map(({ _cachedAt: _, ...copy }) => copy)
        .sort((a, b) => a.id.localeCompare(b.id)),
    }).toEqual({
      cached: [makeActorCopy("persona_host", "New Name", "🧵"), makeActorCopy("bot_host", "Host Bot")],
      stored: [makeActorCopy("bot_host", "Host Bot"), makeActorCopy("persona_host", "New Name", "🧵")],
    })

    cleanup()
  })

  it("ignores actor_copy:upserted for another workspace", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("actor_copy:upserted", {
      workspaceId: "ws_other",
      actorCopy: { ...makeActorCopy("persona_host", "Elsewhere"), workspaceId: "ws_other" },
    })

    expect({
      cached: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.actorCopies,
      stored: await db.actorCopies.toArray(),
    }).toEqual({ cached: undefined, stored: [] })

    cleanup()
  })

  it("subscribes the current user when they are added to a stream at runtime", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [],
        streamMemberships: [],
      })
    )

    const subscribeStream = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    emit("stream:member_added", {
      workspaceId: "ws_1",
      streamId: "stream_added",
      memberId: "member_1",
      stream: {
        id: "stream_added",
        workspaceId: "ws_1",
        type: "channel",
        displayName: "Added",
        slug: "added",
        description: null,
        visibility: "public",
        parentStreamId: null,
        rootStreamId: null,
        companionMode: "off",
        companionPersonaId: null,
        createdBy: "member_2",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
    })

    await Promise.resolve()

    expect(subscribeStream).toHaveBeenCalledWith("stream_added")
    expect(await db.streamMemberships.get("ws_1:stream_added")).toBeDefined()

    cleanup()
  })

  it.each([
    ["refetches", "a private channel the viewer could not see", "private", true],
    ["keeps", "a channel already in the cache", "public", false],
  ])(
    "%s the bootstrap and activity feed, which list a host's docs and hidden activity, when the viewer is added to %s",
    async (_verb, _host, visibility, invalidated) => {
      const queryClient = new QueryClient()
      const cached = visibility === "public"
      const host = makeStream("stream_host", { visibility: visibility as Stream["visibility"], createdBy: "member_2" })
      queryClient.setQueryData(
        workspaceKeys.bootstrap("ws_1"),
        makeBootstrap({
          users: [makeWorkspaceUser()],
          streams: cached ? [{ ...host, lastMessagePreview: null }] : [],
        })
      )
      queryClient.setQueryData(activityKeys.list("ws_1"), [])
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
        getCurrentStreamId: () => undefined,
        getCurrentUser: () => ({ id: "workos_1" }),
        subscribeStream: vi.fn(),
        refreshWorkspace: vi.fn(),
      })

      emit("stream:member_added", { workspaceId: "ws_1", streamId: host.id, memberId: "member_1", stream: host })
      await Promise.resolve()

      expect({
        bootstrap: queryClient.getQueryState(workspaceKeys.bootstrap("ws_1"))?.isInvalidated,
        feed: queryClient.getQueryState(activityKeys.list("ws_1"))?.isInvalidated,
      }).toEqual({ bootstrap: invalidated, feed: invalidated })
      cleanup()
    }
  )

  it("updates the membership read pointer when a stream:read socket event arrives", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [
          {
            id: "stream_1",
            workspaceId: "ws_1",
            type: "channel",
            displayName: "Engineering",
            slug: "engineering",
            description: null,
            visibility: "public",
            parentStreamId: null,
            rootStreamId: null,
            companionMode: "off",
            companionPersonaId: null,
            createdBy: "member_1",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            archivedAt: null,
            lastMessagePreview: null,
          },
        ],
        streamMemberships: [
          {
            streamId: "stream_1",
            memberId: "member_1",
            notificationLevel: "everything",
            joinedAt: new Date().toISOString(),
          },
        ],
        unreadCounts: { stream_1: 1 },
        mentionCounts: { stream_1: 0 },
        activityCounts: { stream_1: 0 },
      })
    )

    await db.streams.put({
      id: "stream_1",
      workspaceId: "ws_1",
      type: "channel",
      displayName: "Engineering",
      slug: "engineering",
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "member_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
      _cachedAt: Date.now(),
    })
    await db.streamMemberships.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      memberId: "member_1",
      notificationLevel: "everything",
      joinedAt: new Date().toISOString(),
      _cachedAt: Date.now(),
    })
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 1 },
      mentionCounts: { stream_1: 0 },
      activityCounts: { stream_1: 0 },
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })

    const subscribeStream = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => "stream_1",
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_new",
      lastReadSequence: "12",
    })

    await Promise.resolve()

    // The frontier lands in stream_read_state: IDB row + bootstrap map.
    // Membership is never written on a read.
    await vi.waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
        workspaceId: "ws_1",
        streamId: "stream_1",
        lastReadEventId: "event_new",
        lastReadSequence: "12",
      })
    })
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1).toMatchObject({
      lastReadEventId: "event_new",
      lastReadSequence: "12",
    })

    cleanup()
  })

  it("max-merges the standalone frontier on stream:read — a stale replay never regresses it", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [],
        streamMemberships: [],
        streamReadState: {
          stream_1: { lastReadEventId: "event_new", lastReadSequence: "20", lastReadAt: null },
        },
      })
    )
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "event_new",
      lastReadSequence: "20",
      lastReadAt: null,
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    // A replayed/stale advance from catch-up, below the stored frontier.
    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_old",
      lastReadSequence: "10",
      lastReadOrdinal: 3,
    })

    await Promise.resolve()

    // The monotonic store keeps the higher frontier (cache + IDB).
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadEventId).toBe("event_new")
    expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("20")
    await vi.waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
        lastReadEventId: "event_new",
        lastReadSequence: "20",
      })
    })

    cleanup()
  })

  it("a sequence-less stream:read never overwrites an EXISTING frontier", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [],
        streamMemberships: [
          {
            streamId: "stream_1",
            memberId: "member_1",
            notificationLevel: null,
            joinedAt: new Date().toISOString(),
          },
        ],
        streamReadState: {
          stream_1: { lastReadEventId: "event_new", lastReadSequence: "20", lastReadAt: null },
        },
      })
    )
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "event_new",
      lastReadSequence: "20",
      lastReadAt: null,
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    // Legacy payload: no lastReadSequence. Event ids are not order-comparable,
    // so the frontier must not be touched — the next bootstrap reconciles.
    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_legacy",
      lastReadOrdinal: 3,
    })

    await Promise.resolve()

    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadEventId).toBe("event_new")
    expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("20")
    await vi.waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
        lastReadEventId: "event_new",
        lastReadSequence: "20",
      })
    })

    cleanup()
  })

  it("a sequence-less stream:read leaves a present explicit-NULL standalone row unchanged", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [],
        streamMemberships: [],
        // Explicit unread-to-zero: the row exists with a null watermark.
        streamReadState: {
          stream_1: { lastReadEventId: null, lastReadSequence: "0", lastReadAt: null },
        },
      })
    )
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: null,
      lastReadSequence: "0",
      lastReadAt: null,
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_legacy",
      lastReadOrdinal: 3,
    })

    await Promise.resolve()

    // Row presence is authoritative — the sequence-less event id can't be
    // ordered against the explicit frontier, so the row stays.
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadEventId).toBeNull()
    expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("0")
    await vi.waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
        lastReadEventId: null,
        lastReadSequence: "0",
      })
    })

    cleanup()
  })

  it("a sequence-less stream:read seeds a compatibility row when no standalone frontier exists", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [],
        streamMemberships: [],
        // No streamReadState entry — pre-cutover client state.
      })
    )

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_legacy",
      lastReadOrdinal: 3,
    })

    await Promise.resolve()

    // Seeding is allowed: row presence beats the membership fallback, with a
    // null sequence marking "frontier from a sequence-less legacy event".
    await vi.waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
        lastReadEventId: "event_legacy",
        lastReadSequence: null,
      })
    })
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1).toMatchObject({
      lastReadEventId: "event_legacy",
      lastReadSequence: null,
    })

    cleanup()
  })

  it("stream:read_set SETs the standalone frontier — explicit unread may regress it, null included", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streams: [],
        streamMemberships: [],
        streamReadState: {
          stream_1: { lastReadEventId: "event_new", lastReadSequence: "20", lastReadAt: null },
        },
      })
    )
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "event_new",
      lastReadSequence: "20",
      lastReadAt: null,
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    // Mark-unread-to-zero: the pointer parks before the first message. The
    // present null must beat the stored non-null frontier.
    emit("stream:read_set", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: null,
      lastReadSequence: "0",
      lastReadOrdinal: 0,
    })

    await Promise.resolve()

    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadEventId).toBeNull()
    expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("0")
    await vi.waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
        lastReadEventId: null,
        lastReadSequence: "0",
      })
    })

    cleanup()
  })

  it("puts a stream row on stream:unarchived when none exists in IDB (swept while archived)", async () => {
    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    // No pre-existing row — a bare .update() would no-op and silently lose it.
    emit("stream:unarchived", {
      workspaceId: "ws_1",
      streamId: "stream_unarch",
      stream: makeStream("stream_unarch", { archivedAt: null }),
    })

    await vi.waitFor(async () => {
      const row = await db.streams.get(["ws_1", "stream_unarch"])
      expect(row).toBeDefined()
      expect(row?.archivedAt).toBeNull()
      expect(row?.lastMessagePreview).toBeNull()
    })

    cleanup()
  })

  it.each(["stream:created", "stream:updated", "stream:archived", "stream:unarchived"])(
    "should leave this workspace's copy untouched when %s arrives for another workspace",
    async (event) => {
      const own = { ...makeStream("stream_copied"), lastMessagePreview: null }
      await db.streams.put({ ...own, _cachedAt: 1 })
      const queryClient = new QueryClient()
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap({ streams: [own] }))
      const { socket, emit } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      emit(event, {
        workspaceId: "ws_other",
        streamId: "stream_copied",
        stream: makeStream("stream_copied", {
          workspaceId: "ws_other",
          displayName: "foreign copy",
          archivedAt: "2026-01-01T00:00:00Z",
        }),
      })
      await new Promise((r) => setTimeout(r, 20))

      expect({
        rows: await db.streams.toArray(),
        bootstrapStreams: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streams,
      }).toEqual({ rows: [{ ...own, _cachedAt: 1 }], bootstrapStreams: [own] })

      cleanup()
    }
  )

  it.each(["stream:created", "stream:updated"])(
    "should list an unjoined guest_public channel exactly like a public one when %s arrives",
    async (event) => {
      const listedAfter = async (visibility: Stream["visibility"]) => {
        const queryClient = new QueryClient()
        queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
        const { socket, emit } = createTestSocket()
        const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
        emit(event, { workspaceId: "ws_1", streamId: "stream_open", stream: makeStream("stream_open", { visibility }) })
        await new Promise((r) => setTimeout(r, 20))
        cleanup()
        return queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streams.map((s) => s.id)
      }

      expect({ public: await listedAfter("public"), guestPublic: await listedAfter("guest_public") }).toEqual({
        public: ["stream_open"],
        guestPublic: ["stream_open"],
      })
    }
  )

  it("carries stream:archived / stream:unarchived onto the board rows the stream covers", async () => {
    await db.conversations.clear()
    await seedBoardRow("conv_arch", "ws_1", "thread_1", "stream_arch_board")
    await seedBoardRow("conv_elsewhere", "ws_1", "chan_other", "chan_other")

    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:archived", {
      workspaceId: "ws_1",
      streamId: "stream_arch_board",
      stream: makeStream("stream_arch_board", { archivedAt: "2026-01-01T00:00:00Z" }),
    })
    await vi.waitFor(async () => {
      expect(await db.conversations.get(["ws_1", "conv_arch"])).toMatchObject({ rootArchived: true })
    })
    expect((await db.conversations.get(["ws_1", "conv_elsewhere"]))?.rootArchived).toBeUndefined()

    emit("stream:unarchived", {
      workspaceId: "ws_1",
      streamId: "stream_arch_board",
      stream: makeStream("stream_arch_board", { archivedAt: null }),
    })
    await vi.waitFor(async () => {
      expect(await db.conversations.get(["ws_1", "conv_arch"])).toMatchObject({ rootArchived: false })
    })

    cleanup()
  })

  it("cascades stream:archived over threadStreamIds: board rows, sidebar cache, held activity, and descendant bootstraps", async () => {
    await db.conversations.clear()
    await seedBoardRow("conv_in_thread", "ws_1", "thread_deep", "chan_root")
    await seedBoardRow("conv_elsewhere", "ws_1", "chan_other", "chan_other")

    const heldActivity = (id: string, streamId: string): Activity => ({
      id,
      workspaceId: "ws_1",
      userId: "member_1",
      activityType: "mention",
      streamId,
      messageId: `msg_${id}`,
      actorId: "member_2",
      actorType: "user",
      context: {},
      readAt: null,
      createdAt: new Date().toISOString(),
      isSelf: false,
      emoji: null,
    })
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        streams: [
          { ...makeStream("thread_top"), lastMessagePreview: null },
          { ...makeStream("thread_deep"), lastMessagePreview: null },
          { ...makeStream("chan_other"), lastMessagePreview: null },
        ],
        unreadActivities: [heldActivity("act_deep", "thread_deep"), heldActivity("act_other", "chan_other")],
        activityCounts: { thread_deep: 1, chan_other: 1 },
        mentionCounts: { thread_deep: 1, chan_other: 1 },
        unreadActivityCount: 2,
      })
    )
    queryClient.setQueryData(
      streamKeys.bootstrap("ws_1", "thread_deep"),
      makeStreamBootstrap("thread_deep", { archivedAncestor: null })
    )
    const nearer = { streamId: "thread_mid", archivedAt: "2025-12-01T00:00:00Z" }
    queryClient.setQueryData(
      streamKeys.bootstrap("ws_1", "thread_nearer"),
      makeStreamBootstrap("thread_nearer", { archivedAncestor: nearer })
    )
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:archived", {
      workspaceId: "ws_1",
      streamId: "thread_top",
      stream: makeStream("thread_top", { type: "thread", archivedAt: "2026-01-01T00:00:00Z" }),
      threadStreamIds: ["thread_deep", "thread_nearer"],
    })

    await vi.waitFor(async () => {
      expect(await db.conversations.get(["ws_1", "conv_in_thread"])).toMatchObject({ rootArchived: true })
    })
    expect((await db.conversations.get(["ws_1", "conv_elsewhere"]))?.rootArchived).toBeUndefined()
    const sidebar = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(sidebar?.streams.map((s) => s.id)).toEqual(["chan_other"])
    expect({
      held: sidebar?.unreadActivities?.map((a) => a.id),
      mentionCounts: sidebar?.mentionCounts,
      unreadActivityCount: sidebar?.unreadActivityCount,
    }).toEqual({ held: ["act_other"], mentionCounts: { chan_other: 1 }, unreadActivityCount: 1 })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: activityKeys.list("ws_1") })
    invalidate.mockClear()
    expect(
      queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "thread_deep"))?.archivedAncestor
    ).toEqual({ streamId: "thread_top", archivedAt: "2026-01-01T00:00:00Z" })
    expect(
      queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "thread_nearer"))?.archivedAncestor
    ).toEqual(nearer)

    emit("stream:unarchived", {
      workspaceId: "ws_1",
      streamId: "thread_top",
      stream: makeStream("thread_top", { type: "thread", archivedAt: null }),
      threadStreamIds: ["thread_deep", "thread_nearer"],
    })
    await vi.waitFor(async () => {
      expect(await db.conversations.get(["ws_1", "conv_in_thread"])).toMatchObject({ rootArchived: false })
    })
    expect(
      queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "thread_deep"))?.archivedAncestor
    ).toBeNull()
    expect(
      queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "thread_nearer"))?.archivedAncestor
    ).toEqual(nearer)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: activityKeys.list("ws_1") })

    cleanup()
  })

  it("keeps board rows and descendant bootstraps sealed on an inert stream:unarchived under an archived ancestor", async () => {
    await db.conversations.clear()
    await db.streams.put({
      ...makeStream("chan_sealed", { archivedAt: "2026-01-01T00:00:00Z" }),
      lastMessagePreview: null,
      _cachedAt: Date.now(),
    })
    await seedBoardRow("conv_inert", "ws_1", "thread_inert_child", "chan_sealed")
    await db.conversations.update(["ws_1", "conv_inert"], { rootArchived: true })

    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    queryClient.setQueryData(
      streamKeys.bootstrap("ws_1", "thread_inert_child"),
      makeStreamBootstrap("thread_inert_child", {
        archivedAncestor: { streamId: "thread_inert", archivedAt: "2026-02-01T00:00:00Z" },
      })
    )
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:unarchived", {
      workspaceId: "ws_1",
      streamId: "thread_inert",
      stream: makeStream("thread_inert", {
        type: "thread",
        parentStreamId: "chan_sealed",
        rootStreamId: "chan_sealed",
        archivedAt: null,
      }),
      threadStreamIds: ["thread_inert_child"],
    })

    await vi.waitFor(async () => {
      expect((await db.streams.get(["ws_1", "thread_inert"]))?.archivedAt).toBeNull()
    })
    expect(await db.conversations.get(["ws_1", "conv_inert"])).toMatchObject({ rootArchived: true })
    expect(
      queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "thread_inert_child"))?.archivedAncestor
    ).toEqual({ streamId: "thread_inert", archivedAt: "2026-02-01T00:00:00Z" })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: activityKeys.list("ws_1") })

    cleanup()
  })

  it("preserves an existing row's lastMessagePreview on stream:unarchived", async () => {
    await db.streams.put({
      ...makeStream("stream_unarch2", { archivedAt: "2026-01-01T00:00:00Z" }),
      lastMessagePreview: {
        authorId: "member_1",
        authorType: "user",
        content: "kept",
        createdAt: "2026-01-01T00:00:00Z",
      },
      _cachedAt: Date.now(),
    })

    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:unarchived", {
      workspaceId: "ws_1",
      streamId: "stream_unarch2",
      stream: makeStream("stream_unarch2", { archivedAt: null }),
    })

    await vi.waitFor(async () => {
      const row = await db.streams.get(["ws_1", "stream_unarch2"])
      expect(row?.archivedAt).toBeNull()
      // Partial-merge upsert keeps the preview the socket payload never carries.
      expect(row?.lastMessagePreview?.content).toBe("kept")
    })

    cleanup()
  })
})

describe("unread counter events (absolute payloads, sync phase 2c)", () => {
  const preview = {
    authorId: "member_2",
    authorType: "user" as const,
    content: "hello",
    createdAt: new Date().toISOString(),
  }

  function membership(streamId: string) {
    return {
      streamId,
      memberId: "member_1",
      notificationLevel: null,
      joinedAt: new Date().toISOString(),
    }
  }

  /**
   * Fixture: stream_1 has 5 messages, 1 unread (implied read position 4),
   * 1 mention + 1 activity; stream_2 contributes 1 activity to the total.
   */
  function fixtureActivity(id: string, streamId: string, activityType: string): Activity {
    return {
      id,
      workspaceId: "ws_1",
      userId: "member_1",
      activityType,
      streamId,
      messageId: `msg_${id}`,
      actorId: "member_2",
      actorType: "user",
      context: {},
      readAt: null,
      createdAt: new Date().toISOString(),
      isSelf: false,
      emoji: null,
    }
  }

  async function seedCounterFixture(queryClient: QueryClient) {
    // The held set is the source of truth: stream_1 has one unread mention,
    // stream_2 one unread message. The count fields below are their projection.
    const unreadActivities = [
      fixtureActivity("act_s1", "stream_1", "mention"),
      fixtureActivity("act_s2", "stream_2", "message"),
    ]
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()],
        streamMemberships: [membership("stream_1"), membership("stream_2")],
        unreadCounts: { stream_1: 1 },
        mentionCounts: { stream_1: 1 },
        activityCounts: { stream_1: 1, stream_2: 1 },
        unreadActivityCount: 2,
        unreadActivities,
        messageCounts: { stream_1: 5 },
      })
    )

    const now = Date.now()
    await db.workspaceUsers.put({ ...makeWorkspaceUser(), _cachedAt: now })
    await db.streamMemberships.bulkPut(
      ["stream_1", "stream_2"].map((streamId) => ({
        ...membership(streamId),
        id: `ws_1:${streamId}`,
        workspaceId: "ws_1",
        _cachedAt: now,
      }))
    )
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 1 },
      mentionCounts: { stream_1: 1 },
      activityCounts: { stream_1: 1, stream_2: 1 },
      unreadActivityCount: 2,
      unreadActivities,
      latestOrdinals: { stream_1: 5 },
      mutedStreamIds: [],
      _cachedAt: now,
    })
  }

  function register(queryClient: QueryClient, currentStreamId?: string) {
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => currentStreamId,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })
    return { emit, cleanup }
  }

  beforeEach(async () => {
    await Promise.all([
      db.streams.clear(),
      db.streamMemberships.clear(),
      db.streamReadState.clear(),
      db.workspaceUsers.clear(),
      db.unreadState.clear(),
    ])
  })

  it("applies stream:activity ordinals as absolutes — duplicates converge", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    const payload = {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "member_2",
      sequence: "9",
      messageOrdinal: 6,
      lastMessagePreview: preview,
    }
    emit("stream:activity", payload)
    emit("stream:activity", payload)

    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadCounts.stream_1).toBe(2)
    expect(bootstrap?.messageCounts?.stream_1).toBe(6)

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadCounts.stream_1).toBe(2)
      expect(state?.latestOrdinals?.stream_1).toBe(6)
    })

    cleanup()
  })

  it("stream:activity records one activityApply sample per event", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)
    const capture = new PerfCapture()
    armPerfCapture(capture)

    emit("stream:activity", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "member_2",
      sequence: "9",
      messageOrdinal: 6,
      lastMessagePreview: preview,
    })

    const samples = capture.snapshot().filter((s) => s.name === "stream.activityApply")
    expect(samples).toHaveLength(1)
    expect(samples[0].value).toBeTypeOf("number")

    armPerfCapture(NO_CAPTURE)
    cleanup()
  })

  it("advances the read position for own messages instead of skipping the event", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    emit("stream:activity", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "member_1",
      sequence: "9",
      messageOrdinal: 6,
      lastMessagePreview: preview,
    })

    // The server auto-advances the author's read pointer in the send
    // transaction, so the prior unread message clears too.
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadCounts.stream_1).toBe(0)

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadCounts.stream_1).toBe(0)
      expect(state?.latestOrdinals?.stream_1).toBe(6)
    })

    cleanup()
  })

  it("raises unread for another author's message even while its route is focused", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient, "stream_1")

    emit("stream:activity", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "member_2",
      sequence: "9",
      messageOrdinal: 6,
      lastMessagePreview: preview,
    })

    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.unreadCounts.stream_1).toBe(2)
    await vi.waitFor(async () => {
      expect((await db.unreadState.get("ws_1"))?.unreadCounts.stream_1).toBe(2)
    })

    cleanup()
  })

  it("raises unread for the currently viewed stream without a direct membership", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (current) =>
      current ? { ...current, streamMemberships: [] } : current
    )
    const { emit, cleanup } = register(queryClient, "stream_1")

    emit("stream:activity", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "member_2",
      sequence: "9",
      messageOrdinal: 6,
      lastMessagePreview: preview,
    })

    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.unreadCounts.stream_1).toBe(2)
    await vi.waitFor(async () => {
      expect((await db.unreadState.get("ws_1"))?.unreadCounts.stream_1).toBe(2)
    })

    cleanup()
  })

  it("raises unread for the viewed stream while its window is unfocused", async () => {
    const focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false)
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient, "stream_1")

    emit("stream:activity", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "member_2",
      sequence: "9",
      messageOrdinal: 6,
      lastMessagePreview: preview,
    })

    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.unreadCounts.stream_1).toBe(2)
    await vi.waitFor(async () => {
      expect((await db.unreadState.get("ws_1"))?.unreadCounts.stream_1).toBe(2)
    })

    cleanup()
    focusSpy.mockRestore()
  })

  it("applies stream:read absolute positions — newer messages stay unread", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    // 7 messages now exist; the read position covers 6 of them.
    emit("stream:activity", {
      workspaceId: "ws_1",
      streamId: "stream_1",
      authorId: "member_2",
      sequence: "10",
      messageOrdinal: 7,
      lastMessagePreview: preview,
    })
    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_6",
      lastReadSequence: "8",
      lastReadOrdinal: 6,
    })

    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadCounts.stream_1).toBe(1)
    expect(bootstrap?.mentionCounts.stream_1 ?? 0).toBe(0)
    expect(bootstrap?.activityCounts.stream_1 ?? 0).toBe(0)
    // stream_1's rows dropped on read (coupling); stream_2's activity survives.
    expect(bootstrap?.unreadActivityCount).toBe(1)

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadCounts.stream_1).toBe(1)
      expect(state?.unreadActivityCount).toBe(1)
    })

    cleanup()
  })

  it("sets held membership from stream:read's post-write inboxHeld, server-authoritative", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_6",
      lastReadSequence: "8",
      lastReadOrdinal: 5,
      inboxHeld: true,
    })

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.inboxHeldStreamIds).toEqual(["stream_1"])
    })

    cleanup()
  })

  it("leaves held membership untouched when stream:read omits inboxHeld", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    await db.unreadState.update("ws_1", { inboxHeldStreamIds: ["stream_1"] })
    const { emit, cleanup } = register(queryClient)

    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_6",
      lastReadSequence: "8",
      lastReadOrdinal: 5,
    })

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadCounts.stream_1).toBe(0)
    })
    // No inboxHeld in the payload — the pre-existing hold must survive.
    expect((await db.unreadState.get("ws_1"))?.inboxHeldStreamIds).toEqual(["stream_1"])

    cleanup()
  })

  it("applies stream:read_all reads as absolute positions", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    emit("stream:read_all", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamIds: ["stream_1", "stream_2"],
      reads: [
        { streamId: "stream_1", lastReadOrdinal: 5 },
        { streamId: "stream_2", lastReadOrdinal: 3 },
      ],
    })

    // The counter fold and the cache publication land only after the atomic
    // IDB transaction commits (a failed transaction publishes nothing).
    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadCounts.stream_1).toBe(0)
      expect(state?.unreadActivityCount).toBe(0)
      const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
      expect(bootstrap?.unreadCounts.stream_1).toBe(0)
      expect(bootstrap?.activityCounts).toEqual({})
      expect(bootstrap?.unreadActivityCount).toBe(0)
    })

    cleanup()
  })

  it("stream:read_all stamps standalone rows so an in-flight bootstrap preserves them", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    // A frontier written long before any in-flight fetch.
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_77",
      lastReadSequence: "77",
      lastReadAt: null,
      _cachedAt: Date.now() - 60_000,
    })
    const before = (await db.streamReadState.get("ws_1:stream_1"))?._cachedAt ?? 0

    emit("stream:read_all", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamIds: ["stream_1", "stream_2"],
      reads: [
        { streamId: "stream_1", lastReadOrdinal: 5 },
        { streamId: "stream_2", lastReadOrdinal: 3 },
      ],
    })

    // The stamp (not the value) moves: read_all carries no event ids, but an
    // in-flight bootstrap's per-stream merge must keep this row, not restore
    // a pre-read_all snapshot over it.
    await vi.waitFor(async () => {
      const row = await db.streamReadState.get("ws_1:stream_1")
      expect(row?._cachedAt).toBeGreaterThan(before)
      expect(row?.lastReadEventId).toBe("evt_77")
      expect(row?.lastReadSequence).toBe("77")
    })
    // read_all carries ordinals only — it must never fabricate a frontier row.
    expect(await db.streamReadState.get("ws_1:stream_2")).toBeUndefined()

    cleanup()
  })

  it("holds activity for a focused route until a viewport read clears it", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient, "stream_1")

    const before = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    emit("activity:created", {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      activity: {
        id: "act_viewed",
        activityType: "message",
        streamId: "stream_1",
        messageId: "msg_viewed",
        actorId: "member_2",
        actorType: "user",
        context: {},
        createdAt: new Date().toISOString(),
        isSelf: false,
        emoji: null,
      },
    })

    const after = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(after?.activityCounts.stream_1).toBe((before?.activityCounts.stream_1 ?? 0) + 1)
    expect(after?.unreadActivityCount).toBe((before?.unreadActivityCount ?? 0) + 1)

    cleanup()
  })

  it("holds an activity for the viewed stream when unfocused, and for other streams", async () => {
    const focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false)
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient, "stream_1")

    const base = {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      activity: {
        id: "act_unfocused",
        activityType: "message",
        streamId: "stream_1",
        messageId: "msg_unfocused",
        actorId: "member_2",
        actorType: "user",
        context: {},
        createdAt: new Date().toISOString(),
        isSelf: false,
        emoji: null,
      },
    }
    const before = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    emit("activity:created", base)
    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.activityCounts.stream_1).toBe(
      (before?.activityCounts.stream_1 ?? 0) + 1
    )

    // A different stream is held even while focused on stream_1.
    focusSpy.mockReturnValue(true)
    emit("activity:created", {
      ...base,
      activity: { ...base.activity, id: "act_other", messageId: "msg_other", streamId: "stream_2" },
    })
    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.activityCounts.stream_2).toBe(
      (before?.activityCounts.stream_2 ?? 0) + 1
    )

    cleanup()
    focusSpy.mockRestore()
  })

  it("upserts activity:created rows by id (idempotent) and derives counts from the held set", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    const payload = {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      activity: {
        id: "act_1",
        activityType: "mention",
        streamId: "stream_1",
        messageId: "msg_1",
        actorId: "member_2",
        actorType: "user",
        context: {},
        createdAt: new Date().toISOString(),
        isSelf: false,
        emoji: null,
      },
    }
    // A duplicate (sync-log replay) must upsert by id, never double-count.
    emit("activity:created", payload)
    emit("activity:created", payload)

    let bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    // Fixture seeded stream_1 with one mention (act_s1); act_1 adds a second.
    expect(bootstrap?.mentionCounts.stream_1).toBe(2)
    expect(bootstrap?.activityCounts.stream_1).toBe(2)
    expect(bootstrap?.unreadActivityCount).toBe(3) // stream_1: 2, stream_2: 1

    // A distinct id adds another held row.
    emit("activity:created", { ...payload, activity: { ...payload.activity, id: "act_2", messageId: "msg_2" } })
    bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.activityCounts.stream_1).toBe(3)
    expect(bootstrap?.unreadActivityCount).toBe(4)

    // A self row is never held (it doesn't count as unread).
    emit("activity:created", {
      ...payload,
      activity: { ...payload.activity, id: "act_self", messageId: "msg_self", isSelf: true },
    })
    bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadActivityCount).toBe(4)

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadActivityCount).toBe(4)
      expect(state?.unreadActivities?.length).toBe(4)
    })

    cleanup()
  })

  it("activity:read drops held rows by id, re-derives counts, and is idempotent on replay", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    // A read performed on another device drops exactly the listed ids;
    // unknown ids (already dropped, or outside the capped held set) no-op.
    emit("activity:read", {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      activityIds: ["act_s1", "act_unknown"],
      streamIds: ["stream_1"],
    })

    let bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadActivities?.map((a) => a.id)).toEqual(["act_s2"])
    expect(bootstrap?.activityCounts).toEqual({ stream_2: 1 })
    expect(bootstrap?.mentionCounts).toEqual({})
    expect(bootstrap?.unreadActivityCount).toBe(1)

    // Duplicate/replayed event is a no-op.
    emit("activity:read", {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      activityIds: ["act_s1"],
      streamIds: ["stream_1"],
    })
    bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadActivityCount).toBe(1)

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadActivities?.map((a) => a.id)).toEqual(["act_s2"])
      expect(state?.unreadActivityCount).toBe(1)
    })

    cleanup()
  })

  it("should tell the service worker to clear this workspace's stream banner when activity:read names the stream", async () => {
    const postMessage = vi.fn()
    const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker")
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: { postMessage } },
    })
    try {
      const queryClient = new QueryClient()
      await seedCounterFixture(queryClient)
      const { emit, cleanup } = register(queryClient)

      emit("activity:read", {
        workspaceId: "ws_1",
        targetUserId: "member_1",
        activityIds: ["act_s1"],
        streamIds: ["stream_1"],
      })

      expect(postMessage.mock.calls).toEqual([
        [{ type: SW_MSG_CLEAR_NOTIFICATIONS, workspaceId: "ws_1", streamId: "stream_1" }],
      ])
      cleanup()
    } finally {
      if (originalServiceWorker) Object.defineProperty(navigator, "serviceWorker", originalServiceWorker)
      else Reflect.deleteProperty(navigator, "serviceWorker")
    }
  })

  it("catch-up ordering: a creation replayed after a read settles held (snapshot semantics)", async () => {
    // A row created after the read (its id absent from the delta) stays unread:
    // replay applies the read first (unknown-id no-op), then the creation.
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

    emit("activity:read", {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      activityIds: ["act_read_elsewhere"],
      streamIds: ["stream_1"],
    })
    emit("activity:created", {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      activity: {
        id: "act_late",
        activityType: "message",
        streamId: "stream_1",
        messageId: "msg_late",
        actorId: "member_2",
        actorType: "user",
        context: {},
        createdAt: new Date().toISOString(),
        isSelf: false,
        emoji: null,
      },
    })

    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadActivities?.map((a) => a.id)).toContain("act_late")
    expect(bootstrap?.unreadActivityCount).toBe(3)

    cleanup()
  })
})

describe("latest ordinal seeding and reconnect merge (sync phase 2c)", () => {
  beforeEach(async () => {
    await Promise.all([db.unreadState.clear(), db.streamReadState.clear()])
  })

  it("applyWorkspaceBootstrap seeds latestOrdinals from messageCounts", async () => {
    await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        unreadCounts: { stream_1: 2 },
        messageCounts: { stream_1: 7 },
      })
    )

    expect((await db.unreadState.get("ws_1"))?.latestOrdinals).toEqual({ stream_1: 7 })
  })

  it("applyWorkspaceBootstrap heals a drifted stream even when another stream keeps the local row fresh", async () => {
    const fetchStartedAt = Date.now() - 1000
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      // stream_drifted: stale local zero (server says 3 unread). stream_busy:
      // touched during the fetch window, its local count must survive.
      unreadCounts: { stream_drifted: 0, stream_busy: 5 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: { stream_drifted: 8, stream_busy: 12 },
      mutedStreamIds: [],
      counterTouchedAt: { stream_busy: fetchStartedAt + 200 },
      _cachedAt: fetchStartedAt + 200,
    })

    const { bootstrap: effective } = await applyWorkspaceBootstrap(
      "ws_1",
      makeBootstrap({
        unreadCounts: { stream_drifted: 3, stream_busy: 9 },
        messageCounts: { stream_drifted: 8, stream_busy: 9 },
      }),
      fetchStartedAt
    )

    const row = await db.unreadState.get("ws_1")
    expect(row?.unreadCounts).toEqual({ stream_drifted: 3, stream_busy: 5 })
    expect(row?.latestOrdinals).toEqual({ stream_drifted: 8, stream_busy: 12 })
    // The returned bootstrap (written to the query cache by callers) carries
    // the same merged counters as IDB.
    expect(effective.unreadCounts).toEqual({ stream_drifted: 3, stream_busy: 5 })
    expect(effective.messageCounts).toEqual({ stream_drifted: 8, stream_busy: 12 })
  })

  it("mergeReconnectWorkspaceBootstrap keeps each stream's ordinal paired with its winning unread source", () => {
    const fetchStartedAt = Date.now() - 1000
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({
        unreadCounts: { stream_fresh: 9, stream_stale: 9, stream_gone: 9 },
        messageCounts: { stream_fresh: 9, stream_stale: 9, stream_gone: 9 },
      }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(["stream_stale"]),
      terminalStreamIds: new Set(["stream_gone"]),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
      localUnreadState: {
        id: "ws_1",
        workspaceId: "ws_1",
        // stream_fresh was TOUCHED during the fetch window, so its local pair
        // wins; stream_stale rides the failed-catch-up branch and keeps its
        // local unread but has NO local ordinal — its baseline must drop
        // rather than pair the server ordinal with the local unread.
        unreadCounts: { stream_fresh: 2, stream_stale: 1 },
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        latestOrdinals: { stream_fresh: 11 },
        mutedStreamIds: [],
        counterTouchedAt: { stream_fresh: fetchStartedAt + 500 },
        _cachedAt: fetchStartedAt + 500,
      },
      fetchStartedAt,
    })

    expect(merged.unreadCounts).toEqual({ stream_fresh: 2, stream_stale: 1 })
    expect(merged.messageCounts).toEqual({ stream_fresh: 11 })
  })

  it("mergeReconnectWorkspaceBootstrap lets the server heal a stream the local row did not touch during the fetch", () => {
    const fetchStartedAt = Date.now() - 1000
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({
        unreadCounts: { stream_drifted: 4, stream_busy: 9 },
        messageCounts: { stream_drifted: 10, stream_busy: 9 },
      }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
      localUnreadState: {
        id: "ws_1",
        workspaceId: "ws_1",
        // The row is "fresh" (stream_busy was touched during the fetch), but
        // stream_drifted was NOT — its stale local zero must lose to the
        // server's count instead of riding the row-level freshness.
        unreadCounts: { stream_drifted: 0, stream_busy: 3 },
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        latestOrdinals: { stream_drifted: 10, stream_busy: 12 },
        mutedStreamIds: [],
        counterTouchedAt: { stream_busy: fetchStartedAt + 200 },
        _cachedAt: fetchStartedAt + 200,
      },
      fetchStartedAt,
    })

    expect(merged.unreadCounts).toEqual({ stream_drifted: 4, stream_busy: 3 })
    expect(merged.messageCounts).toEqual({ stream_drifted: 10, stream_busy: 12 })
  })

  it("mergeReconnectWorkspaceBootstrap keeps a locally-cleared hold from being reinstated by a stale snapshot", () => {
    const fetchStartedAt = Date.now() - 1000
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({
        unreadCounts: { stream_held: 0 },
        inboxHeldStreamIds: ["stream_held"],
      }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
      localUnreadState: {
        id: "ws_1",
        workspaceId: "ws_1",
        // stream_held was cleared locally after the server snapshot was taken;
        // the touched-set must win so the stale snapshot can't reinstate it.
        unreadCounts: { stream_held: 0 },
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        inboxHeldStreamIds: [],
        mutedStreamIds: [],
        counterTouchedAt: { stream_held: fetchStartedAt + 500 },
        _cachedAt: fetchStartedAt + 500,
      },
      fetchStartedAt,
    })

    expect(merged.inboxHeldStreamIds).toEqual([])
  })

  it("mergeReconnectWorkspaceBootstrap drops a terminal stream's held membership", () => {
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({ inboxHeldStreamIds: ["stream_gone"] }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(),
      terminalStreamIds: new Set(["stream_gone"]),
      localStreams: [],
      localMemberships: [],
      localReadStates: [],
    })

    expect(merged.inboxHeldStreamIds).toEqual([])
  })
})

describe("agent-activity sidebar socket handlers", () => {
  const handlerRefs = {
    getCurrentStreamId: () => undefined,
    getCurrentUser: () => ({ id: "workos_1" }),
    subscribeStream: vi.fn(),
    refreshWorkspace: vi.fn(),
  }

  async function putStream(id: string, rootStreamId: string | null, parentAnchorId: string | null = null) {
    await db.streams.put({
      id,
      workspaceId: "ws_1",
      type: rootStreamId ? "thread" : "channel",
      displayName: id,
      slug: null,
      description: null,
      visibility: "public",
      parentStreamId: rootStreamId,
      parentAnchorId,
      rootStreamId,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
      _cachedAt: Date.now(),
    })
  }

  beforeEach(async () => {
    resetAgentActivityStore()
    await db.streams.clear()
  })

  it("upserts on started (wrapped outbox shape), resolving the channel root, and removes on the flat session-room completed shape", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_1", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })

    expect(getAgentActivityForStream("ws_1", "stream_ch").map((s) => s.sessionId)).toEqual(["sess_1"])

    // Flat session-room shape (trace dialog open on the shared socket).
    await emitAsync("agent_session:completed", { sessionId: "sess_1" })
    expect(getAgentActivityForStream("ws_1", "stream_ch")).toEqual([])

    cleanup()
  })

  it("keys a started thread session under its parent anchor and its trigger message", async () => {
    await putStream("stream_ch", null)
    await putStream("stream_thr", "stream_ch", "event_card")
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_thr",
      event: {
        payload: {
          sessionId: "sess_anchored",
          personaName: "Ariadne",
          triggerMessageId: "msg_trigger",
          startedAt: "2026-07-16T00:00:00.000Z",
        },
      },
    })

    expect(getAgentActivityForAnchor("ws_1", "event_card")).toEqual([
      {
        sessionId: "sess_anchored",
        streamId: "stream_thr",
        rootStreamId: "stream_ch",
        parentAnchorId: "event_card",
        triggerMessageId: "msg_trigger",
        personaName: "Ariadne",
        startedAt: "2026-07-16T00:00:00.000Z",
        currentStepType: undefined,
        stepCount: undefined,
        messageCount: undefined,
        substep: undefined,
      },
    ])
    expect(getAgentActivityForAnchor("ws_1", "msg_trigger").map((s) => s.sessionId)).toEqual(["sess_anchored"])

    cleanup()
  })

  it("anchors an activity_started session on the payload when the thread row has not landed in IDB yet", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:activity_started", {
      sessionId: "sess_racing",
      triggerMessageId: "msg_trigger",
      personaName: "Ariadne",
      threadStreamId: "stream_unlanded",
      parentMessageId: "msg_anchor",
    })

    expect(getAgentActivityForAnchor("ws_1", "msg_anchor")).toMatchObject([
      {
        sessionId: "sess_racing",
        streamId: "stream_unlanded",
        rootStreamId: "stream_unlanded",
        parentAnchorId: "msg_anchor",
        triggerMessageId: "msg_trigger",
        personaName: "Ariadne",
      },
    ])

    cleanup()
  })

  it("anchors an untracked progress tick on the payload when the thread row has not landed in IDB yet", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:progress", {
      workspaceId: "ws_1",
      streamId: "stream_unlanded",
      sessionId: "sess_racing",
      triggerMessageId: "msg_trigger",
      personaName: "Ariadne",
      stepCount: 3,
      messageCount: 0,
      currentStepType: "thinking",
      parentMessageId: "msg_anchor",
    })

    expect(getAgentActivityForAnchor("ws_1", "msg_anchor")).toMatchObject([
      {
        sessionId: "sess_racing",
        streamId: "stream_unlanded",
        parentAnchorId: "msg_anchor",
        triggerMessageId: "msg_trigger",
        currentStepType: "thinking",
        stepCount: 3,
      },
    ])

    cleanup()
  })

  it("allows a retry to resume after its live activity ends", async () => {
    await putStream("stream_ch", null)
    await putStream("stream_thr", "stream_ch")
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_thr",
      event: { payload: { sessionId: "sess_retry", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })
    await emitAsync("agent_session:activity_ended", { sessionId: "sess_retry", triggerMessageId: "msg_1" })
    expect(getAgentActivityForStream("ws_1", "stream_thr")).toEqual([])

    await emitAsync("agent_session:activity_started", {
      sessionId: "sess_retry",
      triggerMessageId: "msg_1",
      personaName: "Ariadne",
      threadStreamId: "stream_thr",
    })
    expect(getAgentActivityForStream("ws_1", "stream_thr").map((session) => session.sessionId)).toEqual(["sess_retry"])

    cleanup()
  })

  it("keeps a thread session on the thread and honors the cross-workspace guard", async () => {
    await putStream("stream_ch", null)
    await putStream("stream_thr", "stream_ch")
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_thr",
      event: { payload: { sessionId: "sess_thr", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })
    expect(getAgentActivityForStream("ws_1", "stream_ch")).toEqual([])
    expect(getAgentActivityForStream("ws_1", "stream_thr").map((s) => s.sessionId)).toEqual(["sess_thr"])

    // Different workspace — ignored.
    await emitAsync("agent_session:started", {
      workspaceId: "ws_other",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_other", personaName: "X", startedAt: "2026-07-16T00:00:00.000Z" } },
    })
    expect(getAgentActivityForStream("ws_1", "stream_ch")).toEqual([])
    expect(getAgentActivityForStream("ws_1", "stream_thr").map((s) => s.sessionId)).toEqual(["sess_thr"])

    cleanup()
  })

  it("preserves lifecycle order when a terminal event arrives during started root resolution", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emit, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_race", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })
    await emitAsync("agent_session:completed", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_race" } },
    })

    expect(getAgentActivityForStream("ws_1", "stream_ch")).toEqual([])
    cleanup()
  })

  it("skips an uncached thread and leaves progress on a tracked session a no-op", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    // Started for a stream not in the cache — skipped, nothing tracked.
    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_uncached",
      event: { payload: { sessionId: "sess_u", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })
    expect(getAgentActivityForStream("ws_1", "stream_uncached")).toEqual([])

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_p", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })

    await emitAsync("agent_session:progress", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      sessionId: "sess_p",
      personaName: "Ariadne",
    })
    expect(getAgentActivityForStream("ws_1", "stream_ch").map((s) => s.sessionId)).toEqual(["sess_p"])

    cleanup()
  })

  it("folds live counts from progress ticks onto a tracked session", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_c", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })
    // The join-time bootstrap tick: it lands before any board row mounts, so the
    // counts must survive in the store for a late-mounting row to read.
    await emitAsync("agent_session:progress", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      sessionId: "sess_c",
      personaName: "Ariadne",
      stepCount: 5,
      messageCount: 1,
      currentStepType: "web_search",
    })
    expect(getAgentSession("ws_1", "sess_c")).toMatchObject({
      stepCount: 5,
      messageCount: 1,
      currentStepType: "web_search",
    })

    await emitAsync("agent_session:substep", {
      sessionId: "sess_c",
      streamId: "stream_ch",
      substep: "Reading the migration",
      updatedAt: "2026-07-16T00:00:02.000Z",
    })
    expect(getAgentSession("ws_1", "sess_c")).toMatchObject({ substep: "Reading the migration" })

    cleanup()
  })

  it("decrypts a sealed substep, and skips it when the session is locked", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_e", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })

    const decrypt = vi.spyOn(agentSubstep, "decryptAgentSubstepText").mockResolvedValue("Planning queries…")
    await emitAsync("agent_session:substep", {
      workspaceId: "ws_1",
      sessionId: "sess_e",
      streamId: "stream_ch",
      ciphertext: "c1",
      envelope: { v: 1 },
      updatedAt: "2026-07-16T00:00:02.000Z",
    })
    expect(getAgentSession("ws_1", "sess_e")).toMatchObject({ substep: "Planning queries…" })

    // Locked session (or a failed open): the helper returns null and the ephemeral
    // substep is skipped rather than blanking the applied one.
    decrypt.mockResolvedValue(null)
    await emitAsync("agent_session:substep", {
      workspaceId: "ws_1",
      sessionId: "sess_e",
      streamId: "stream_ch",
      ciphertext: "c2",
      envelope: { v: 1 },
      updatedAt: "2026-07-16T00:00:03.000Z",
    })
    expect(getAgentSession("ws_1", "sess_e")).toMatchObject({ substep: "Planning queries…" })

    // A redelivery of the older substep (stream room + parent room) is dropped.
    decrypt.mockResolvedValue("Evaluating results…")
    await emitAsync("agent_session:substep", {
      workspaceId: "ws_1",
      sessionId: "sess_e",
      streamId: "stream_ch",
      ciphertext: "c1",
      envelope: { v: 1 },
      updatedAt: "2026-07-16T00:00:01.000Z",
    })
    expect(getAgentSession("ws_1", "sess_e")).toMatchObject({ substep: "Planning queries…" })

    decrypt.mockRestore()
    cleanup()
  })

  it("skips the substep decrypt entirely for a session it doesn't track", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    const decrypt = vi.spyOn(agentSubstep, "decryptAgentSubstepText").mockResolvedValue("Planning queries…")
    await emitAsync("agent_session:substep", {
      workspaceId: "ws_1",
      sessionId: "sess_untracked",
      streamId: "stream_ch",
      ciphertext: "c1",
      envelope: { v: 1 },
      updatedAt: "2026-07-16T00:00:02.000Z",
    })

    expect(decrypt).not.toHaveBeenCalled()
    decrypt.mockRestore()
    cleanup()
  })

  it("applies a terminal event without waiting on a pending substep decrypt", async () => {
    await putStream("stream_ch", null)
    const queryClient = new QueryClient()
    const { socket, emit, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("agent_session:started", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_slow", personaName: "Ariadne", startedAt: "2026-07-16T00:00:00.000Z" } },
    })

    let resolveDecrypt: (text: string | null) => void = () => {}
    const pending = new Promise<string | null>((resolve) => {
      resolveDecrypt = resolve
    })
    const decrypt = vi.spyOn(agentSubstep, "decryptAgentSubstepText").mockReturnValue(pending)

    emit("agent_session:substep", {
      workspaceId: "ws_1",
      sessionId: "sess_slow",
      streamId: "stream_ch",
      ciphertext: "c1",
      envelope: { v: 1 },
      updatedAt: "2026-07-16T00:00:02.000Z",
    })

    // The decrypt is still open; the terminal event must not queue behind it.
    await emitAsync("agent_session:completed", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_slow" } },
    })
    expect(getAgentSession("ws_1", "sess_slow")).toBeUndefined()

    // The late decrypt lands on a removed session and is a no-op.
    resolveDecrypt("Planning queries…")
    await pending
    await Promise.resolve()
    expect(getAgentSession("ws_1", "sess_slow")).toBeUndefined()

    decrypt.mockRestore()
    cleanup()
  })
})

/** A board row anchored in `streamId` under `rootStreamId`, as the board store writes it. */
async function seedBoardRow(id: string, workspaceId: string, streamId: string, rootStreamId: string) {
  await db.conversations.put({
    id,
    workspaceId,
    rootStreamId,
    conversation: { id, streamId, lastActivityAt: "2026-06-20T12:00:00.000Z" },
    openingMessage: null,
    recentMessages: [],
    totalReplies: 0,
    _lastActivityMs: Date.parse("2026-06-20T12:00:00.000Z"),
    _cachedAt: Date.now(),
  } as never)
}

describe("stream:member_removed board cleanup", () => {
  const handlerRefs = {
    getCurrentStreamId: () => undefined,
    getCurrentUser: () => ({ id: "workos_1" }),
    subscribeStream: vi.fn(),
    refreshWorkspace: vi.fn(),
  }

  function seededClient(visibility: "public" | "private") {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()] as never,
        streams: [{ ...makeStream("chan_x", { visibility }), lastMessagePreview: null }] as StreamWithPreview[],
        streamMemberships: [
          { streamId: "chan_x", memberId: "member_1", notificationLevel: null, joinedAt: new Date().toISOString() },
        ] as StreamMember[],
      })
    )
    return queryClient
  }

  beforeEach(async () => {
    await db.conversations.clear()
  })

  it("drops the stream's board rows when the viewer loses access to a private stream", async () => {
    await seedBoardRow("conv_x", "ws_1", "thread_x", "chan_x")
    await seedBoardRow("conv_keep", "ws_1", "chan_y", "chan_y")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", seededClient("private"), handlerRefs)

    emit("stream:member_removed", { workspaceId: "ws_1", streamId: "chan_x", memberId: "member_1" })

    await vi.waitFor(async () => {
      expect(await db.conversations.get(["ws_1", "conv_x"])).toBeUndefined()
    })
    expect(await db.conversations.get(["ws_1", "conv_keep"])).toBeDefined()
    cleanup()
  })

  it("drops the cached threads of a private root the viewer was removed from (INV-62)", async () => {
    const queryClient = seededClient("private")
    const descendants = [
      makeStream("thread_t", { type: "thread", parentStreamId: "chan_x", rootStreamId: "chan_x" }),
      makeStream("thread_t2", { type: "thread", parentStreamId: "thread_t", rootStreamId: "chan_x" }),
      makeStream("thread_other", { type: "thread", parentStreamId: "chan_y", rootStreamId: "chan_y" }),
    ]
    // Archived rows ride only IndexedDB and `archivedStreams`, never the active streams cache.
    const archived = makeStream("thread_archived", {
      type: "thread",
      parentStreamId: "chan_x",
      rootStreamId: "chan_x",
      archivedAt: "2026-10-01T00:00:00.000Z",
    })
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) => ({
      ...old!,
      streams: [...old!.streams, ...descendants.map((s) => ({ ...s, lastMessagePreview: null }))],
      archivedStreams: [archived],
    }))
    await db.streams.clear()
    await db.streams.bulkPut([...descendants, archived].map((s) => ({ ...s, _cachedAt: Date.now() })))
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:member_removed", { workspaceId: "ws_1", streamId: "chan_x", memberId: "member_1" })

    await vi.waitFor(async () => {
      expect(await db.streams.get(["ws_1", "thread_t2"])).toBeUndefined()
    })
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!
    expect({
      cached: bootstrap.streams.map((s) => s.id),
      archived: bootstrap.archivedStreams,
      stored: (await db.streams.where("workspaceId").equals("ws_1").toArray()).map((s) => s.id),
    }).toEqual({ cached: ["thread_other"], archived: [], stored: ["thread_other"] })
    cleanup()
  })

  it("drops the held activity, badges, unread counts and read positions of a private root and its threads the viewer was removed from", async () => {
    const held = (id: string, streamId: string): Activity => ({
      id,
      workspaceId: "ws_1",
      userId: "member_1",
      activityType: "mention",
      streamId,
      messageId: `msg_${id}`,
      actorId: "member_2",
      actorType: "user",
      context: {},
      readAt: null,
      createdAt: new Date().toISOString(),
      isSelf: false,
      emoji: null,
    })
    const queryClient = seededClient("private")
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) => ({
      ...old!,
      streams: [
        ...old!.streams,
        {
          ...makeStream("thread_t", { type: "thread", parentStreamId: "chan_x", rootStreamId: "chan_x" }),
          lastMessagePreview: null,
        },
        { ...makeStream("chan_y"), lastMessagePreview: null },
      ],
      unreadCounts: { chan_x: 2, thread_t: 1, chan_y: 3 },
      unreadActivities: [held("act_root", "chan_x"), held("act_thread", "thread_t"), held("act_other", "chan_y")],
      activityCounts: { chan_x: 1, thread_t: 1, chan_y: 1 },
      mentionCounts: { chan_x: 1, thread_t: 1, chan_y: 1 },
      unreadActivityCount: 3,
    }))
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { chan_x: 2, thread_t: 1, chan_y: 3 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: {},
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })
    await db.streamReadState.bulkPut(
      ["thread_t", "chan_y"].map((streamId) => ({
        id: `ws_1:${streamId}`,
        workspaceId: "ws_1",
        streamId,
        lastReadEventId: "evt_1",
        lastReadSequence: "1",
        lastReadAt: null,
        _cachedAt: Date.now(),
      }))
    )
    const reminder: Activity = { ...held("act_reminder", "chan_x"), activityType: "saved_reminder", streamId: null }
    queryClient.setQueryData(
      activityKeys.listFiltered("ws_1", { unreadOnly: false, mineOnly: false, othersOnly: false }),
      [held("act_root", "chan_x"), held("act_thread", "thread_t"), held("act_other", "chan_y"), reminder]
    )
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:member_removed", { workspaceId: "ws_1", streamId: "chan_x", memberId: "member_1" })

    await vi.waitFor(async () => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: activityKeys.list("ws_1") })
      expect((await db.unreadState.get("ws_1"))?.unreadCounts).toEqual({ chan_y: 3 })
      expect(await db.streamReadState.get("ws_1:thread_t")).toBeUndefined()
    })
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!
    const feed = queryClient.getQueryData<Activity[]>(
      activityKeys.listFiltered("ws_1", { unreadOnly: false, mineOnly: false, othersOnly: false })
    )
    expect({
      unreadCounts: bootstrap.unreadCounts,
      readStates: (await db.streamReadState.where("workspaceId").equals("ws_1").toArray()).map((r) => r.streamId),
      held: bootstrap.unreadActivities?.map((a) => a.id),
      activityCounts: bootstrap.activityCounts,
      mentionCounts: bootstrap.mentionCounts,
      unreadActivityCount: bootstrap.unreadActivityCount,
      feed: feed?.map((a) => a.id),
    }).toEqual({
      unreadCounts: { chan_y: 3 },
      readStates: ["chan_y"],
      held: ["act_other"],
      activityCounts: { chan_y: 1 },
      mentionCounts: { chan_y: 1 },
      unreadActivityCount: 1,
      feed: ["act_other", "act_reminder"],
    })
    cleanup()
  })

  it("keeps a thread and its unread count when the viewer leaves it but stays in its private root (INV-62)", async () => {
    await seedBoardRow("conv_t", "ws_1", "thread_t", "chan_x")
    const queryClient = seededClient("private")
    const thread = makeStream("thread_t", {
      type: "thread",
      visibility: "private",
      parentStreamId: "chan_x",
      rootStreamId: "chan_x",
    })
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) => ({
      ...old!,
      streams: [...old!.streams, { ...thread, lastMessagePreview: null }],
      streamMemberships: [
        ...old!.streamMemberships,
        { streamId: "thread_t", memberId: "member_1", notificationLevel: null, joinedAt: new Date().toISOString() },
      ] as StreamMember[],
      unreadCounts: { chan_x: 2, thread_t: 1 },
    }))
    await db.streams.clear()
    await db.streams.put({ ...thread, _cachedAt: Date.now() })
    await db.streamReadState.put({
      id: "ws_1:thread_t",
      workspaceId: "ws_1",
      streamId: "thread_t",
      lastReadEventId: "evt_1",
      lastReadSequence: "1",
      lastReadAt: null,
      _cachedAt: Date.now(),
    })
    await db.streamMemberships.put({
      id: "ws_1:thread_t",
      workspaceId: "ws_1",
      streamId: "thread_t",
      memberId: "member_1",
      notificationLevel: null,
      joinedAt: new Date().toISOString(),
      _cachedAt: Date.now(),
    })
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("stream:member_removed", { workspaceId: "ws_1", streamId: "thread_t", memberId: "member_1" })

    await vi.waitFor(async () => {
      expect(await db.streamMemberships.get("ws_1:thread_t")).toBeUndefined()
    })
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!
    expect({
      memberships: bootstrap.streamMemberships.map((m) => m.streamId),
      cached: bootstrap.streams.map((s) => s.id),
      unreadCounts: bootstrap.unreadCounts,
      stored: (await db.streams.where("workspaceId").equals("ws_1").toArray()).map((s) => s.id),
      boardRow: (await db.conversations.get(["ws_1", "conv_t"]))?.id,
      readPosition: (await db.streamReadState.get("ws_1:thread_t"))?.lastReadEventId,
    }).toEqual({
      memberships: ["chan_x"],
      cached: ["chan_x", "thread_t"],
      unreadCounts: { chan_x: 2, thread_t: 1 },
      stored: ["thread_t"],
      boardRow: "conv_t",
      readPosition: "evt_1",
    })
    cleanup()
  })

  it("keeps the board rows of a PUBLIC stream — a public root grants read without membership (INV-62)", async () => {
    await seedBoardRow("conv_x", "ws_1", "thread_x", "chan_x")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", seededClient("public"), handlerRefs)

    emit("stream:member_removed", { workspaceId: "ws_1", streamId: "chan_x", memberId: "member_1" })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await db.conversations.get(["ws_1", "conv_x"])).toBeDefined()
    cleanup()
  })

  it("keeps the membership gone when a stream bootstrap fetched before the removal lands after it", async () => {
    await db.streamMemberships.put({
      id: "ws_1:chan_x",
      workspaceId: "ws_1",
      streamId: "chan_x",
      memberId: "member_1",
      notificationLevel: null,
      joinedAt: "2026-01-01T00:00:00.000Z",
      _cachedAt: 1_000,
    })
    const fetchStartedAt = Date.now()
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", seededClient("public"), handlerRefs)

    emit("stream:member_removed", { workspaceId: "ws_1", streamId: "chan_x", memberId: "member_1" })
    await vi.waitFor(async () => {
      expect(await db.streamMemberships.get("ws_1:chan_x")).toBeUndefined()
    })
    await applyStreamBootstrap(
      "ws_1",
      "chan_x",
      makeStreamBootstrap("chan_x", {
        membership: {
          streamId: "chan_x",
          memberId: "member_1",
          notificationLevel: null,
          joinedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
      { fetchStartedAt }
    )

    expect(await db.streamMemberships.get("ws_1:chan_x")).toBeUndefined()
    cleanup()
  })

  it("leaves the board alone when someone else is removed", async () => {
    await seedBoardRow("conv_x", "ws_1", "thread_x", "chan_x")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", seededClient("private"), handlerRefs)

    emit("stream:member_removed", { workspaceId: "ws_1", streamId: "chan_x", memberId: "member_2" })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await db.conversations.get(["ws_1", "conv_x"])).toBeDefined()
    cleanup()
  })
})

describe("stream:doc_moved", () => {
  const handlerRefs = {
    getCurrentStreamId: () => undefined,
    getCurrentUser: () => ({ id: "workos_1" }),
    subscribeStream: vi.fn(),
    refreshWorkspace: vi.fn(),
  }
  const doc = makeStream("doc_d", { type: "doc", parentStreamId: "chan_a", rootStreamId: "chan_a" })
  const section = makeStream("thread_s", { type: "thread", parentStreamId: "doc_d", rootStreamId: "chan_a" })
  const archivedSection = makeStream("thread_old", {
    type: "thread",
    parentStreamId: "doc_d",
    rootStreamId: "chan_a",
    archivedAt: "2026-10-01T00:00:00.000Z",
  })
  const movedDoc = {
    ...doc,
    parentStreamId: "chan_b",
    rootStreamId: "chan_b",
    visibility: "private" as const,
    memoryMode: "off" as const,
  }
  const moved = {
    workspaceId: "ws_1",
    streamId: "chan_a",
    doc: movedDoc,
    movedStreamIds: ["doc_d", "thread_s", "thread_old"],
    threadCompanion: { companionMode: "on" as const, companionPersonaId: "persona_ariadne" },
  }

  async function seed(hosts: Stream[], cachedDoc: boolean) {
    const queryClient = new QueryClient()
    const active = cachedDoc ? [doc, section] : [section]
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        users: [makeWorkspaceUser()] as never,
        streams: [...hosts, ...active].map((s) => ({ ...s, lastMessagePreview: null })) as StreamWithPreview[],
        archivedStreams: [archivedSection],
      })
    )
    queryClient.setQueryData(docKeys.list("ws_1"), {
      docs: [{ id: "doc_d" }, { id: "doc_other" }],
    } as unknown as DocListResponse)
    queryClient.setQueryData(streamKeys.detail("ws_1", "thread_s"), section)
    await db.streams.clear()
    await db.streams.bulkPut([...active, archivedSection].map((s) => ({ ...s, _cachedAt: Date.now() })))
    return queryClient
  }

  const snapshot = async (queryClient: QueryClient) => {
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!
    const pick = (s: Partial<Stream> | undefined) =>
      s && {
        id: s.id,
        parentStreamId: s.parentStreamId,
        rootStreamId: s.rootStreamId,
        visibility: s.visibility,
        memoryMode: s.memoryMode,
        companionMode: s.companionMode,
        companionPersonaId: s.companionPersonaId,
      }
    const stored = await db.streams.where("workspaceId").equals("ws_1").sortBy("id")
    return {
      cached: bootstrap.streams.filter((s) => s.id === "doc_d" || s.id.startsWith("thread_")).map(pick),
      archived: bootstrap.archivedStreams?.map(pick),
      stored: stored.map(pick),
      detail: pick(queryClient.getQueryData<Stream>(streamKeys.detail("ws_1", "thread_s"))),
      listed: queryClient.getQueryData<DocListResponse>(docKeys.list("ws_1"))?.docs.map((d) => d.id),
    }
  }

  it("re-roots the doc and its sections under a new host the viewer reads, adding a doc it lacked", async () => {
    const queryClient = await seed([makeStream("chan_a"), makeStream("chan_b", { visibility: "private" })], false)
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("stream:doc_moved", moved)
    await emitAsync("stream:doc_moved", { ...moved, streamId: "chan_b" })

    const rehosted = (id: string, parentStreamId: string) => ({
      id,
      parentStreamId,
      rootStreamId: "chan_b",
      visibility: "private",
      memoryMode: "off",
      companionMode: "off",
      companionPersonaId: null,
    })
    const thread = (id: string) => ({
      ...rehosted(id, "doc_d"),
      companionMode: "on",
      companionPersonaId: "persona_ariadne",
    })
    expect(await snapshot(queryClient)).toEqual({
      cached: [thread("thread_s"), rehosted("doc_d", "chan_b")],
      archived: [thread("thread_old")],
      stored: [rehosted("doc_d", "chan_b"), thread("thread_old"), thread("thread_s")],
      detail: thread("thread_s"),
      listed: ["doc_d", "doc_other"],
    })
    cleanup()
  })

  it("prunes the doc and its sections, archived included, when the viewer cannot read the new host", async () => {
    const queryClient = await seed([makeStream("chan_a")], true)
    handlerRefs.refreshWorkspace.mockClear()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("stream:doc_moved", moved)
    await vi.waitFor(async () => {
      expect(await db.streams.get(["ws_1", "thread_old"])).toBeUndefined()
    })

    expect(await snapshot(queryClient)).toEqual({
      cached: [],
      archived: [],
      stored: [],
      detail: {
        id: "thread_s",
        parentStreamId: "doc_d",
        rootStreamId: "chan_a",
        visibility: "public",
        memoryMode: undefined,
        companionMode: "off",
        companionPersonaId: null,
      },
      listed: ["doc_other"],
    })
    expect(handlerRefs.refreshWorkspace).toHaveBeenCalledOnce()
    cleanup()
  })

  it("asks the server to re-list a pruned doc, which a share grant's reader gets back", async () => {
    const queryClient = await seed([makeStream("chan_a")], true)
    let releaseRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const refreshWorkspace = vi.fn(async () => {
      await refreshGate
      const { bootstrap } = await applyWorkspaceBootstrap(
        "ws_1",
        makeBootstrap({
          streams: [
            { ...makeStream("chan_a"), lastMessagePreview: null },
            { ...movedDoc, lastMessagePreview: null },
          ],
        })
      )
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), bootstrap)
    })
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, { ...handlerRefs, refreshWorkspace })

    await emitAsync("stream:doc_moved", moved)
    await vi.waitFor(async () => {
      expect(await db.streams.get(["ws_1", "doc_d"])).toBeUndefined()
    })
    expect(refreshWorkspace).toHaveBeenCalledOnce()
    expect(queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streams).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "doc_d" })])
    )
    releaseRefresh()
    await vi.waitFor(async () => {
      expect((await db.streams.get(["ws_1", "doc_d"]))?.rootStreamId).toBe("chan_b")
    })
    const refreshed = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!

    expect({
      refreshed: refreshWorkspace.mock.calls.length,
      listed: refreshed.streams.map((s) => s.id),
      stored: (await db.streams.get(["ws_1", "doc_d"]))?.rootStreamId,
    }).toEqual({ refreshed: 1, listed: ["chan_a", "doc_d"], stored: "chan_b" })
    cleanup()
  })

  it("re-lists a lifted doc and its child doc only after pruning the cached subtree", async () => {
    const queryClient = await seed([makeStream("chan_a")], true)
    const childDoc = makeStream("doc_g", {
      type: "doc",
      parentStreamId: "doc_d",
      rootStreamId: "chan_a",
    })
    await db.streams.put({ ...childDoc, _cachedAt: Date.now() })
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) => ({
      ...old!,
      streams: [...old!.streams, { ...childDoc, lastMessagePreview: null }],
    }))

    let releaseRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    let cacheAfterPrune: string[] | null = null
    const liftedDoc = { ...doc, parentStreamId: null, rootStreamId: null }
    const refreshWorkspace = vi.fn(async () => {
      cacheAfterPrune = queryClient
        .getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!
        .streams.filter((stream) => ["doc_d", "doc_g", "thread_s"].includes(stream.id))
        .map((stream) => stream.id)
      await refreshGate
      const { bootstrap } = await applyWorkspaceBootstrap(
        "ws_1",
        makeBootstrap({
          streams: [
            { ...makeStream("chan_a"), lastMessagePreview: null },
            { ...liftedDoc, lastMessagePreview: null },
            { ...section, rootStreamId: "doc_d", lastMessagePreview: null },
            { ...childDoc, rootStreamId: "doc_d", lastMessagePreview: null },
          ],
        })
      )
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), bootstrap)
    })
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, { ...handlerRefs, refreshWorkspace })

    await emitAsync("stream:doc_moved", {
      ...moved,
      doc: liftedDoc,
      movedStreamIds: ["doc_d", "thread_s", "thread_old", "doc_g"],
    })
    await vi.waitFor(() => expect(refreshWorkspace).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(cacheAfterPrune).toEqual([]))
    releaseRefresh()

    await vi.waitFor(() => {
      const streams = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!.streams
      expect(streams.map((stream) => stream.id)).toContain("doc_g")
    })
    expect(
      queryClient
        .getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))!
        .streams.filter((stream) => ["doc_d", "doc_g", "thread_s"].includes(stream.id))
        .map(({ id, parentStreamId, rootStreamId }) => ({ id, parentStreamId, rootStreamId }))
        .sort((a, b) => a.id.localeCompare(b.id))
    ).toEqual([
      { id: "doc_d", parentStreamId: null, rootStreamId: null },
      { id: "doc_g", parentStreamId: "doc_d", rootStreamId: "doc_d" },
      { id: "thread_s", parentStreamId: "doc_d", rootStreamId: "doc_d" },
    ])
    cleanup()
  })
})

describe("stream:activity is the single preview writer", () => {
  const serverPreview = {
    authorId: "member_2",
    authorType: "user" as const,
    content: "**bold** from the server",
    createdAt: "2026-08-04T10:00:00.000Z",
  }

  function activity(streamId: string) {
    return {
      workspaceId: "ws_1",
      streamId,
      authorId: "member_2",
      sequence: "9",
      messageOrdinal: 6,
      lastMessagePreview: serverPreview,
    }
  }

  async function seedStreamRow(streamId: string) {
    await db.streams.put({
      id: streamId,
      workspaceId: "ws_1",
      rootStreamId: streamId,
      lastMessagePreview: null,
      _cachedAt: Date.now(),
    } as never)
  }

  function register(queryClient: QueryClient, currentStreamId?: string) {
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => currentStreamId,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })
    return { emit, cleanup }
  }

  beforeEach(async () => {
    await Promise.all([db.streams.clear(), db.unreadState.clear()])
  })

  it("stream:activity writes the server markdown as the preview content", async () => {
    const streamId = "stream_activity_markdown"
    await seedStreamRow(streamId)
    const queryClient = new QueryClient()
    const { emit, cleanup } = register(queryClient)

    emit("stream:activity", activity(streamId))

    await vi.waitFor(async () => {
      const stored = (await db.streams.get(["ws_1", streamId]))?.lastMessagePreview
      expect({ preview: stored, isString: typeof stored?.content === "string" }).toEqual({
        preview: serverPreview,
        isString: true,
      })
    })

    cleanup()
  })

  it("a stream:activity for the currently-open stream still commits its preview", async () => {
    const streamId = "stream_activity_open"
    await seedStreamRow(streamId)
    const queryClient = new QueryClient()
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined)
    const { emit, cleanup } = register(queryClient, streamId)

    emit("stream:activity", activity(streamId))

    await vi.waitFor(async () => {
      expect((await db.streams.get(["ws_1", streamId]))?.lastMessagePreview).toEqual(serverPreview)
    })
    expect(
      invalidateQueries.mock.calls.some(
        (call) => JSON.stringify(call[0]?.queryKey) === JSON.stringify(streamKeys.bootstrap("ws_1", streamId))
      )
    ).toBe(false)

    cleanup()
  })
})

describe("workspace users and personas that share an id across workspaces (real IndexedDB)", () => {
  const OLD = 1_000

  const userIn = (workspaceId: string, overrides: Record<string, unknown> = {}) => ({
    ...makeWorkspaceUser(),
    id: "usr_copied",
    workspaceId,
    slug: `kris-${workspaceId}`,
    name: `Kris in ${workspaceId}`,
    ...overrides,
  })

  const personaIn = (workspaceId: string, overrides: Record<string, unknown> = {}) => ({
    id: "persona_system_ariadne",
    workspaceId,
    slug: "ariadne",
    name: `Ariadne in ${workspaceId}`,
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    systemPrompt: `prompt of ${workspaceId}`,
    model: "openrouter:anthropic/claude-sonnet-5",
    temperature: 0.5,
    maxTokens: 2048,
    enabledTools: ["search"],
    managedBy: "system" as const,
    ownerUserId: null,
    status: "active" as const,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  })

  const bootstrapFor = (workspaceId: string, overrides: Partial<WorkspaceBootstrap>) =>
    makeBootstrap({ workspace: { ...makeBootstrap().workspace, id: workspaceId }, ...overrides })

  const handlerRefs = {
    getCurrentStreamId: () => undefined,
    getCurrentUser: () => ({ id: "workos_1" }),
    subscribeStream: vi.fn(),
    refreshWorkspace: vi.fn(),
  }

  const byWorkspace = (a: { workspaceId: string }, b: { workspaceId: string }) =>
    a.workspaceId.localeCompare(b.workspaceId)
  const usersByWorkspace = async () => (await db.workspaceUsers.toArray()).sort(byWorkspace)
  const personasByWorkspace = async () => (await db.personas.toArray()).sort(byWorkspace)

  beforeEach(async () => {
    await Promise.all([db.workspaceUsers.clear(), db.personas.clear()])
  })

  it.each([
    ["applyWorkspaceBootstrap", applyWorkspaceBootstrap],
    [
      "applyReconnectBootstrapBatch",
      (workspaceId: string, bootstrap: WorkspaceBootstrap, fetchStartedAt: number) =>
        applyReconnectBootstrapBatch(workspaceId, bootstrap, new Map(), new Set(), new Set(), fetchStartedAt),
    ],
  ])("should leave the other workspace's rows alone when %s writes the same ids", async (_name, apply) => {
    const userB = { ...userIn("ws_b"), _cachedAt: OLD }
    const personaB = { ...personaIn("ws_b"), _cachedAt: OLD }
    await db.workspaceUsers.put(userB)
    await db.personas.put(personaB)
    const userA = userIn("ws_a")
    const systemPersonaA = personaIn("ws_a", { workspaceId: null })

    await apply(
      "ws_a",
      bootstrapFor("ws_a", { users: [userA], personas: [systemPersonaA] } as Partial<WorkspaceBootstrap>),
      Date.now()
    )

    expect({ users: await usersByWorkspace(), personas: await personasByWorkspace() }).toEqual({
      users: [{ ...userA, _cachedAt: expect.any(Number) }, userB],
      personas: [{ ...systemPersonaA, workspaceId: "ws_a", _cachedAt: expect.any(Number) }, personaB],
    })
  })

  it("should delete only the removed workspace's user when workspace_user:removed shares the id", async () => {
    const userA = { ...userIn("ws_a"), _cachedAt: OLD }
    const userB = { ...userIn("ws_b"), _cachedAt: OLD }
    await db.workspaceUsers.bulkPut([userA, userB])
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_a", new QueryClient(), handlerRefs)

    await emitAsync("workspace_user:removed", { workspaceId: "ws_a", removedUserId: "usr_copied" })

    expect(await usersByWorkspace()).toEqual([userB])
    cleanup()
  })

  it("should patch only the broadcasting workspace's persona when agent_config:updated shares the id", async () => {
    const personaA = { ...personaIn("ws_a"), _cachedAt: OLD }
    const personaB = { ...personaIn("ws_b"), _cachedAt: OLD }
    await db.personas.bulkPut([personaA, personaB])
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_a", new QueryClient(), handlerRefs)
    const persona = {
      id: personaA.id,
      slug: "ariadne-renamed",
      name: "Renamed in ws_a",
      description: "now described",
      avatarEmoji: "x",
      avatarUrl: null,
      model: "openrouter:anthropic/claude-opus-5",
      kind: "builtin" as const,
      ownerUserId: null,
      isCustomized: false,
      status: "archived" as const,
    }

    await emitAsync("agent_config:updated", { workspaceId: "ws_a", agentId: personaA.id, persona })

    expect(await personasByWorkspace()).toEqual([
      {
        ...personaA,
        slug: "ariadne-renamed",
        name: "Renamed in ws_a",
        description: "now described",
        avatarEmoji: "x",
        model: "openrouter:anthropic/claude-opus-5",
        status: "archived",
        _cachedAt: expect.any(Number),
      },
      personaB,
    ])
    cleanup()
  })

  it.each([
    ["builtin", "system", null],
    ["custom", "workspace", null],
    ["personal", "user", "usr_owner"],
  ] as const)(
    "should insert a %s persona under the broadcasting workspace when another workspace holds the id",
    async (kind, managedBy, ownerUserId) => {
      const personaB = { ...personaIn("ws_b"), _cachedAt: OLD }
      await db.personas.put(personaB)
      const { socket, emitAsync } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_a", new QueryClient(), handlerRefs)
      const persona = {
        id: personaB.id,
        slug: "ariadne",
        name: "Ariadne in ws_a",
        description: null,
        avatarEmoji: null,
        avatarUrl: null,
        model: "openrouter:anthropic/claude-sonnet-5",
        kind,
        ownerUserId,
        isCustomized: false,
        status: "active" as const,
      }

      await expect(
        emitAsync("agent_config:updated", { workspaceId: "ws_a", agentId: persona.id, persona })
      ).resolves.toBeUndefined()

      expect(await personasByWorkspace()).toEqual([
        {
          id: persona.id,
          workspaceId: "ws_a",
          slug: "ariadne",
          name: "Ariadne in ws_a",
          description: null,
          avatarEmoji: null,
          avatarUrl: null,
          systemPrompt: null,
          model: "openrouter:anthropic/claude-sonnet-5",
          temperature: null,
          maxTokens: null,
          enabledTools: null,
          managedBy,
          ownerUserId,
          status: "active",
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
          _cachedAt: expect.any(Number),
        },
        personaB,
      ])
      cleanup()
    }
  )

  it("should sweep only the bootstrapped workspace's stale users and personas when another workspace holds the same ids", async () => {
    const userA = { ...userIn("ws_a"), _cachedAt: OLD }
    const userB = { ...userIn("ws_b"), _cachedAt: OLD }
    const personaA = { ...personaIn("ws_a"), _cachedAt: OLD }
    const personaB = { ...personaIn("ws_b"), _cachedAt: OLD }
    await db.workspaceUsers.bulkPut([userA, userB])
    await db.personas.bulkPut([personaA, personaB])

    await applyWorkspaceBootstrap("ws_a", bootstrapFor("ws_a", { users: [], personas: [] }), Date.now())

    expect({ users: await usersByWorkspace(), personas: await personasByWorkspace() }).toEqual({
      users: [userB],
      personas: [personaB],
    })
  })
})

describe("a guest's people roster refresh (real IndexedDB)", () => {
  const OLD = 1_000
  const person = (id: string): User => ({ ...makeWorkspaceUser(), id, workosUserId: null, slug: id, name: id })
  const self: User = { ...makeWorkspaceUser(), role: "guest" }

  const memberAdded = (memberId: string, actorType: "user" | "bot" = "user") => ({
    workspaceId: "ws_1",
    streamId: "stream_guest",
    memberId,
    stream: makeStream("stream_guest"),
    event: { id: "evt_added", streamId: "stream_guest", eventType: "member_added", actorId: memberId, actorType },
  })

  const memberJoined = (actorId: string) => ({
    workspaceId: "ws_1",
    streamId: "stream_guest",
    event: { id: "evt_joined", streamId: "stream_guest", eventType: "member_joined", actorId, actorType: "user" },
  })

  const activity = (authorId: string, authorType: "user" | "persona" | "bot" = "user") => ({
    workspaceId: "ws_1",
    streamId: "stream_guest",
    authorId,
    sequence: "9",
    messageOrdinal: 1,
    lastMessagePreview: { authorId, authorType, content: "hello", createdAt: "2026-08-04T10:00:00.000Z" },
  })

  const deferred = <T>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => (resolve = r))
    return { promise, resolve }
  }

  const settleTick = () => new Promise((resolve) => setTimeout(resolve, 0))

  const sortedById = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id))
  const storedUsers = async () => sortedById(await db.workspaceUsers.toArray())
  const stored = (users: User[]) => sortedById(users).map((user) => ({ ...user, _cachedAt: expect.any(Number) }))

  let listUsers: MockInstance<typeof workspacesApi.listUsers>

  function register(users: User[] = [self]) {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap({ users }))
    const { socket, emit, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })
    const bootstrapUsers = () => queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.users
    return { emit, emitAsync, cleanup, bootstrapUsers, queryClient }
  }

  beforeEach(async () => {
    listUsers = vi.spyOn(workspacesApi, "listUsers")
    await Promise.all([db.workspaceUsers.clear(), db.streams.clear(), db.streamMemberships.clear()])
  })

  afterEach(() => {
    listUsers.mockRestore()
    resetWorkspaceStoreCache()
  })

  it("should replace the roster with the fetched people when a guest sees a member_added for someone unknown", async () => {
    const known = person("usr_known")
    const gone = person("usr_gone")
    const newcomer = person("usr_new")
    const fetched = [self, known, newcomer]
    const cachedBefore = [self, known, gone].map((user) => ({ ...user, _cachedAt: OLD }))
    await db.workspaceUsers.bulkPut(cachedBefore)
    seedWorkspaceCache("ws_1", {
      workspace: { ...makeBootstrap().workspace, _cachedAt: OLD },
      users: cachedBefore,
      streams: [],
      memberships: [],
      dmPeers: [],
      personas: [],
      bots: [],
    })
    listUsers.mockResolvedValue(fetched)
    const { emit, cleanup, bootstrapUsers } = register([self, known, gone])

    emit("stream:member_added", memberAdded(newcomer.id))

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored(fetched)))
    expect({
      requests: listUsers.mock.calls,
      users: bootstrapUsers(),
      cached: getCachedWorkspaceTables("ws_1").users,
    }).toEqual({
      requests: [["ws_1"]],
      users: fetched,
      cached: fetched.map((user) => ({ ...user, _cachedAt: expect.any(Number) })),
    })
    cleanup()
  })

  it.each([
    ["is added to a stream themselves", "stream:member_added", () => memberAdded(self.id)],
    ["sees a member_joined for someone unknown", "stream:member_joined", () => memberJoined("usr_new")],
    ["sees a stream:activity from an unknown user", "stream:activity", () => activity("usr_new")],
  ])("should request the roster when a guest %s", async (_name, event, payload) => {
    const newcomer = person("usr_new")
    listUsers.mockResolvedValue([self, newcomer])
    const { emit, cleanup } = register()

    emit(event, payload())

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, newcomer])))
    expect(listUsers).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it.each([
    ["a user the roster holds", () => activity(self.id)],
    ["a persona author", () => activity("persona_helper", "persona")],
    ["a bot author", () => activity("bot_helper", "bot")],
  ])("should not request the roster when a guest sees a stream:activity from %s", (_name, payload) => {
    const { emit, cleanup } = register()

    emit("stream:activity", payload())

    expect(listUsers).not.toHaveBeenCalled()
    cleanup()
  })

  it("should not request the roster when a bot is added to a stream a guest reads", () => {
    const { emit, cleanup } = register()

    emit("stream:member_added", memberAdded("bot_helper", "bot"))

    expect(listUsers).not.toHaveBeenCalled()
    cleanup()
  })

  it("should not request the roster again when an id the last refresh left out posts again", async () => {
    const hidden = person("usr_hidden")
    const other = person("usr_other")
    const later = person("usr_later")
    listUsers.mockResolvedValueOnce([self, other]).mockResolvedValueOnce([self, other, later])
    const { emit, cleanup } = register()

    emit("stream:activity", activity(hidden.id))
    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, other])))
    emit("stream:activity", activity(hidden.id))
    expect(listUsers).toHaveBeenCalledTimes(1)

    emit("stream:activity", activity(later.id))
    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, other, later])))
    expect(listUsers).toHaveBeenCalledTimes(2)
    cleanup()
  })

  it.each([
    ["joins", "stream:member_joined", () => memberJoined("usr_hidden")],
    ["is added to", "stream:member_added", () => memberAdded("usr_hidden")],
  ])(
    "should request the roster again when an id the last refresh left out %s a stream the guest reads",
    async (_name, event, payload) => {
      const hidden = person("usr_hidden")
      listUsers.mockResolvedValueOnce([self]).mockResolvedValueOnce([self, hidden])
      const { emit, cleanup } = register()

      emit("stream:activity", activity(hidden.id))
      await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self])))
      emit(event, payload())

      await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, hidden])))
      expect(listUsers).toHaveBeenCalledTimes(2)
      cleanup()
    }
  )

  it("should leave every cache unchanged and request again when writing the roster fails", async () => {
    const newcomer = person("usr_new")
    listUsers.mockResolvedValue([self, newcomer])
    const bulkPut = vi.spyOn(db.workspaceUsers, "bulkPut").mockRejectedValueOnce(new Error("quota exceeded"))
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const { emit, cleanup, bootstrapUsers } = register()

    emit("stream:activity", activity(newcomer.id))
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalled())
    expect({ users: bootstrapUsers(), stored: await storedUsers() }).toEqual({ users: [self], stored: [] })
    emit("stream:activity", activity(newcomer.id))

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, newcomer])))
    expect({ requests: listUsers.mock.calls.length, users: bootstrapUsers() }).toEqual({
      requests: 2,
      users: [self, newcomer],
    })
    bulkPut.mockRestore()
    consoleError.mockRestore()
    cleanup()
  })

  it("should request the roster again when the author posts after a failed request", async () => {
    const newcomer = person("usr_new")
    listUsers.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([self, newcomer])
    const { emit, cleanup } = register()

    emit("stream:activity", activity(newcomer.id))
    await settleTick()
    expect(await storedUsers()).toEqual([])
    emit("stream:activity", activity(newcomer.id))

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, newcomer])))
    expect(listUsers).toHaveBeenCalledTimes(2)
    cleanup()
  })

  it("should rerun exactly once when two triggers arrive while a request is in flight", async () => {
    const [a, b, c] = [person("usr_a"), person("usr_b"), person("usr_c")]
    const first = deferred<User[]>()
    const second = deferred<User[]>()
    listUsers.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { emit, cleanup } = register()

    emit("stream:member_added", memberAdded(a.id))
    emit("stream:activity", activity(b.id))
    emit("stream:member_joined", memberJoined(c.id))
    expect(listUsers).toHaveBeenCalledTimes(1)

    first.resolve([self, a])
    await vi.waitFor(() => expect(listUsers).toHaveBeenCalledTimes(2))
    second.resolve([self, a, b, c])

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, a, b, c])))
    await settleTick()
    expect(listUsers).toHaveBeenCalledTimes(2)
    cleanup()
  })

  it("should not rerun when the same unknown author posts again while the request is in flight", async () => {
    const newcomer = person("usr_new")
    const pending = deferred<User[]>()
    listUsers.mockReturnValueOnce(pending.promise)
    const { emit, cleanup } = register()

    emit("stream:activity", activity(newcomer.id))
    emit("stream:activity", activity(newcomer.id))
    pending.resolve([self, newcomer])

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, newcomer])))
    await settleTick()
    expect(listUsers).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it("should refetch when a bootstrap refetch replaces the roster while the request is in flight", async () => {
    const leaver = person("usr_leaver")
    const newcomer = person("usr_new")
    const first = deferred<User[]>()
    listUsers.mockReturnValueOnce(first.promise).mockResolvedValueOnce([self, newcomer])
    const { emit, cleanup, bootstrapUsers, queryClient } = register([self, leaver])

    emit("stream:activity", activity(newcomer.id))
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap({ users: [self] }))
    first.resolve([self, leaver, newcomer])

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, newcomer])))
    expect({ requests: listUsers.mock.calls.length, users: bootstrapUsers() }).toEqual({
      requests: 2,
      users: [self, newcomer],
    })
    cleanup()
  })

  it("should not resurrect a removed user when a workspace_user:removed arrives while the request is in flight", async () => {
    const leaver = person("usr_leaver")
    const newcomer = person("usr_new")
    await db.workspaceUsers.bulkPut([self, leaver].map((user) => ({ ...user, _cachedAt: OLD })))
    const first = deferred<User[]>()
    const second = deferred<User[]>()
    listUsers.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { emit, emitAsync, cleanup, bootstrapUsers } = register([self, leaver])

    emit("stream:activity", activity(newcomer.id))
    await emitAsync("workspace_user:removed", { workspaceId: "ws_1", removedUserId: leaver.id })
    first.resolve([self, leaver, newcomer])

    await vi.waitFor(() => expect(listUsers).toHaveBeenCalledTimes(2))
    expect({ users: bootstrapUsers(), stored: await storedUsers() }).toEqual({
      users: [self],
      stored: stored([self]),
    })
    second.resolve([self, newcomer])

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, newcomer])))
    expect(bootstrapUsers()).toEqual([self, newcomer])
    cleanup()
  })

  it("should write nothing when the response lands after the handlers are cleaned up", async () => {
    const newcomer = person("usr_new")
    const pending = deferred<User[]>()
    listUsers.mockReturnValueOnce(pending.promise)
    const { emit, cleanup, bootstrapUsers } = register()

    emit("stream:activity", activity(newcomer.id))
    cleanup()
    pending.resolve([self, newcomer])
    await settleTick()

    expect({ users: bootstrapUsers(), stored: await storedUsers() }).toEqual({ users: [self], stored: [] })
    expect(listUsers).toHaveBeenCalledTimes(1)
  })

  it("should not request the roster for any trigger when the viewer holds workspace:browse", () => {
    const { emit, cleanup } = register([{ ...self, role: "member" }])

    emit("stream:member_added", memberAdded("usr_new"))
    emit("stream:member_added", memberAdded(self.id))
    emit("stream:member_joined", memberJoined("usr_new"))
    emit("stream:activity", activity("usr_new"))

    expect(listUsers).not.toHaveBeenCalled()
    cleanup()
  })

  it("should not request the roster when the workspace bootstrap is not cached yet", () => {
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", new QueryClient(), {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })

    emit("stream:member_added", memberAdded("usr_new"))
    emit("stream:member_joined", memberJoined("usr_new"))
    emit("stream:activity", activity("usr_new"))

    expect(listUsers).not.toHaveBeenCalled()
    cleanup()
  })
})
