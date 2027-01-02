import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from "vitest"
import { toast } from "sonner"
import { db, getActiveDb, ThreaDatabase } from "@/db"
import { setActiveDb } from "@/db/database"
import { bumpAccountGeneration } from "@/db/event-writes"
import { getActiveCall, resetActiveCallsStore } from "@/stores/active-calls-store"
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { streamKeys } from "@/hooks/use-streams"
import {
  applyReconnectBootstrapBatch,
  applyWorkspaceBootstrap,
  applyWorkspaceIdentity,
  mergeReconnectWorkspaceBootstrap,
  registerWorkspaceSocketHandlers,
} from "./workspace-sync"
import { applyStreamBootstrap } from "./stream-sync"
import { SocketEventGate } from "./socket-event-gate"
import { resetRowConfirmations } from "./bootstrap-diff"
import { armPerfCapture, NO_CAPTURE } from "@/lib/perf/capture"
import { activityKeys } from "@/hooks/use-activity"
import { memoKeys } from "@/hooks/use-memos"
import { conversationKeys } from "@/hooks/use-conversations"
import { invitationKeys } from "@/api/invitations"
import { docKeys } from "@/api/docs"
import { workspacesApi } from "@/api/workspaces"
import {
  DEFAULT_SIDEBAR_CONFIG,
  WORKSPACE_PERMISSION_SCOPES,
  type SavedMessageView,
  type ScheduledMessageView,
  type Stream,
  type DocListResponse,
  type EmojiEntry,
  type StreamBootstrap,
  type StreamEvent,
  type StreamMember,
  type StreamWithPreview,
  type User,
  type WorkspaceBootstrap,
  type WorkspacePermissionSlug,
  type Activity,
  type ConnectedWorkspace,
} from "@threahq/types"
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
import { FakeImage, stubImageDecoding } from "@/test/image"
import { makeAgentBot } from "@/test/workspace-rows"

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
    viewerPermissions: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE],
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

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
})

describe("applyWorkspaceBootstrap (real IndexedDB)", () => {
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
    const fetchStartedAt = Date.now() - 1000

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
      _cachedAt: fetchStartedAt - 86400000,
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

    expect(await db.streams.get(["ws_1", "stream_stale"])).toBeUndefined()
    expect(await db.streams.get(["ws_1", "stream_current"])).toBeDefined()
  })

  it("preserves streams written by socket handlers DURING the fetch (race condition)", async () => {
    const fetchStartedAt = Date.now() - 500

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
      _cachedAt: fetchStartedAt + 100,
    })

    await applyWorkspaceBootstrap("ws_1", makeBootstrap(), fetchStartedAt)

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
    expect(returned.streamReadState?.stream_1?.lastReadEventId).toBe("evt_100")
    expect(returned.streamReadState?.stream_1?.lastReadSequence).toBe("100")
  })

  it("should keep a lower local frontier touched during the fetch window over a higher snapshot when it was an explicit unread", async () => {
    const fetchStartedAt = Date.now() - 500
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_30",
      lastReadSequence: "30",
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

    const stored = await db.streamReadState.get("ws_1:stream_1")
    expect({
      stored: { lastReadEventId: stored?.lastReadEventId, lastReadSequence: stored?.lastReadSequence },
      returned: returned.streamReadState?.stream_1?.lastReadSequence,
    }).toEqual({ stored: { lastReadEventId: "evt_30", lastReadSequence: "30" }, returned: "30" })
  })

  it.each([
    {
      path: "applyWorkspaceBootstrap",
      apply: (bootstrap: WorkspaceBootstrap) => applyWorkspaceBootstrap("ws_1", bootstrap, Date.now()),
    },
    {
      path: "applyReconnectBootstrapBatch",
      apply: (bootstrap: WorkspaceBootstrap) =>
        applyReconnectBootstrapBatch("ws_1", bootstrap, new Map(), new Set(), new Set(), Date.now()),
    },
  ])(
    "should keep onboardingStreamId when a bootstrap fetched before the onboarding stream:created carries null via $path",
    async ({ apply }) => {
      await applyWorkspaceBootstrap("ws_1", makeBootstrap({ onboardingStreamId: "stream_onboarding" }), Date.now())

      await apply(makeBootstrap({ onboardingStreamId: null }))

      expect((await db.workspaceMetadata.get("ws_1"))?.onboardingStreamId).toBe("stream_onboarding")
    }
  )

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

  it("persists archived roots from bootstrap.archivedStreams and the sweep keeps them", async () => {
    const fetchStartedAt = Date.now()
    const archivedRoot = makeStream("stream_arch_root", { archivedAt: "2026-01-01T00:00:00Z" })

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

  it("preserves a frontier written DURING the reconnect fetch window (newer _cachedAt)", async () => {
    const fetchStartedAt = Date.now() - 1000

    await db.streamReadState.bulkPut([
      {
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
      new Set(),
      new Set(),
      fetchStartedAt
    )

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
            model: "anthropic/claude-sonnet-5",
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

    beforeEach(() => {
      resetRowConfirmations()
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
      expect(applied.anyChanged).toBe(true)
      expect(getCachedWorkspaceTables("ws_1").streams?.map((s) => s.id)).toEqual(["stream_d1"])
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

  it("should keep an archived local row out of the active streams list when its stream is stale on reconnect", () => {
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({ streams: [] }),
      successfulStreamBootstraps: new Map(),
      staleStreamIds: new Set(["stream_archived_stale", "stream_active_stale"]),
      terminalStreamIds: new Set(),
      localStreams: [
        { ...makeStream("stream_archived_stale", { archivedAt: new Date().toISOString() }), _cachedAt: 0 },
        { ...makeStream("stream_active_stale"), _cachedAt: 0 },
      ],
      localMemberships: [],
      localReadStates: [],
    })

    expect(merged.streams.map((s) => s.id)).toEqual(["stream_active_stale"])
  })

  it("should pair a touched stream's read overlay with its local counters and keep server counters for a mute-only touch", () => {
    const fetchStartedAt = Date.now() - 1000
    const merged = mergeReconnectWorkspaceBootstrap({
      workspaceBootstrap: makeBootstrap({
        unreadCounts: { stream_fresh: 9, stream_muted: 9 },
        messageCounts: { stream_fresh: 9, stream_muted: 9 },
        readMessageIds: { stream_fresh: ["msg_server"] },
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
        unreadCounts: { stream_fresh: 2, stream_muted: 1 },
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        latestOrdinals: { stream_fresh: 11, stream_muted: 4 },
        readMessageIds: { stream_fresh: ["msg_a", "msg_b"] },
        mutedStreamIds: ["stream_muted"],
        counterTouchedAt: { stream_fresh: fetchStartedAt + 500 },
        mutedTouchedAt: { stream_muted: fetchStartedAt + 500 },
        _cachedAt: fetchStartedAt + 500,
      },
      fetchStartedAt,
    })

    expect({
      unreadCounts: merged.unreadCounts,
      messageCounts: merged.messageCounts,
      readMessageIds: merged.readMessageIds,
      mutedStreamIds: merged.mutedStreamIds,
    }).toEqual({
      unreadCounts: { stream_fresh: 2, stream_muted: 9 },
      messageCounts: { stream_fresh: 11, stream_muted: 9 },
      readMessageIds: { stream_fresh: ["msg_a", "msg_b"] },
      mutedStreamIds: ["stream_muted"],
    })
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
          _cachedAt: fetchStartedAt + 100,
        },
      ],
      fetchStartedAt,
    })

    expect(merged.streamReadState).toMatchObject({
      stream_server: { lastReadEventId: "evt_server" },
      stream_touched: { lastReadEventId: "evt_local", lastReadSequence: "20" },
    })
    expect(merged.streamReadState?.stream_terminal).toBeUndefined()
  })
})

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

  describe("attachment updates that arrive before their message", () => {
    const sentEvent = (attachments: Array<Record<string, unknown>>): StreamEvent => ({
      id: "evt_late",
      streamId: "stream_late",
      sequence: "1",
      broadcastSequence: "1",
      eventType: "message_created",
      payload: { messageId: "msg_late", attachments },
      actorId: "member_1",
      actorType: "user",
      createdAt: "2026-11-01T10:00:00.000Z",
    })
    const landMessage = (attachments: Array<Record<string, unknown>>) =>
      db.events.put({ ...sentEvent(attachments), workspaceId: "ws_1", _sequenceNum: 1, _cachedAt: 1 })
    const shownAttachments = async () =>
      ((await db.events.get(["ws_1", "evt_late"]))?.payload as { attachments?: unknown }).attachments

    function openStream(refetched: Array<Record<string, unknown>>) {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const queryKey = streamKeys.bootstrap("ws_1", "stream_late")
      queryClient.setQueryData(queryKey, { events: [] })
      const response = Promise.withResolvers<void>()
      const refetch = vi.fn(async () => {
        const snapshotAt = new Date(Date.now() - 1).toISOString()
        await response.promise
        const bootstrap = {
          stream: { id: "stream_late", workspaceId: "ws_1" },
          events: [sentEvent(refetched)],
          latestSequence: "1",
          snapshotAt,
        } as unknown as StreamBootstrap
        await applyStreamBootstrap("ws_1", "stream_late", bootstrap)
        return bootstrap
      })
      const unsubscribe = new QueryObserver(queryClient, {
        queryKey,
        queryFn: refetch,
        staleTime: Infinity,
      }).subscribe(() => {})
      const { socket, emitAsync } = createTestSocket()
      const unregister = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
      const hear = (event: string, attachmentId: string, change: Record<string, unknown>) =>
        emitAsync(event, {
          workspaceId: "ws_1",
          streamId: "stream_late",
          messageId: "msg_late",
          attachmentId,
          ...change,
        })
      const settled = () =>
        vi.waitFor(() =>
          expect(queryClient.getQueryState(queryKey)).toMatchObject({ status: "success", fetchStatus: "idle" })
        )
      const close = () => {
        unsubscribe()
        unregister()
      }
      return { hear, respond: response.resolve, refetch, settled, close }
    }

    beforeEach(() => db.events.clear())

    it("should keep a finished video finished when its message lands and changes during the refetch", async () => {
      const stream = openStream([
        { id: "attach_a", processingStatus: "completed" },
        { id: "attach_b", processingStatus: "completed" },
      ])
      await stream.hear("attachment:transcoded", "attach_a", { processingStatus: "completed" })
      await landMessage([
        { id: "attach_a", processingStatus: "pending" },
        { id: "attach_b", processingStatus: "pending" },
      ])
      await stream.hear("attachment:transcoded", "attach_b", { processingStatus: "completed" })
      stream.respond()

      await vi.waitFor(async () =>
        expect(await shownAttachments()).toEqual([
          { id: "attach_a", processingStatus: "completed" },
          { id: "attach_b", processingStatus: "completed" },
        ])
      )
      await stream.settled()
      expect(stream.refetch).toHaveBeenCalledTimes(1)
      stream.close()
    })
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

  it.each([
    [
      "stream:read_messages",
      {
        authorId: "member_1",
        streamId: "stream_1",
        readMessageIds: ["msg_5"],
        lastReadEventId: "evt_4",
        lastReadSequence: "40",
        lastReadOrdinal: 4,
      },
    ],
    ["stream:inbox_updated", { authorId: "member_1", streamIds: ["stream_1"], held: true }],
    [
      "actor_copy:upserted",
      {
        actorCopy: { id: "persona_host", workspaceId: "ws_other", originWorkspaceId: "ws_host", name: "Elsewhere" },
      },
    ],
    [
      "agent_config:updated",
      {
        agentId: "persona_forked",
        persona: {
          id: "persona_forked",
          slug: "forked",
          name: "Forked elsewhere",
          description: null,
          avatarEmoji: null,
          avatarUrl: null,
          model: "anthropic/claude-opus-5",
          kind: "custom",
          ownerUserId: null,
          isCustomized: true,
          status: "active",
        },
      },
    ],
    [
      "stream_connection:updated",
      {
        streamId: "stream_shared",
        connection: {
          id: "strconn_1",
          role: "host",
          state: "revoked",
          revision: 3,
          streamId: "stream_shared",
          remoteWorkspaceId: "ws_partner",
          remoteWorkspaceName: "Partner",
          remoteWorkspaceIconKey: null,
          partnerVisibility: "public",
          invitedBy: "member_1",
          acceptedBy: null,
          expiresAt: "2026-10-08T00:00:00.000Z",
        },
      },
    ],
    [
      "conversation:updated",
      { conversation: { id: "conv_x", topicSummary: "elsewhere", lastActivityAt: "2026-06-22T12:00:00.000Z" } },
    ],
  ] as const)("writes nothing when %s arrives for another workspace", async (eventType, payload) => {
    await Promise.all([db.personas.clear(), db.streamConnections.clear(), db.conversations.clear()])
    const unread = {
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 6 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: { stream_1: 10 },
      mutedStreamIds: [],
      inboxHeldStreamIds: [],
      _cachedAt: 1,
    }
    await db.unreadState.put(unread)
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
    const bootstrapBefore = queryClient.getQueryData(workspaceKeys.bootstrap("ws_1"))
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync(eventType, { workspaceId: "ws_other", ...payload })
    await new Promise((r) => setTimeout(r, 20))

    expect({
      unreadState: await db.unreadState.toArray(),
      streamReadState: await db.streamReadState.toArray(),
      actorCopies: await db.actorCopies.toArray(),
      personas: await db.personas.toArray(),
      streamConnections: await db.streamConnections.toArray(),
      conversations: await db.conversations.toArray(),
      bootstrapUnchanged: queryClient.getQueryData(workspaceKeys.bootstrap("ws_1")) === bootstrapBefore,
      invalidations: invalidate.mock.calls,
    }).toEqual({
      unreadState: [unread],
      streamReadState: [],
      actorCopies: [],
      personas: [],
      streamConnections: [],
      conversations: [],
      bootstrapUnchanged: true,
      invalidations: [],
    })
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

  it("should clear a scratchpad's agent bot when stream:updated carries agentBotId null", async () => {
    const queryClient = new QueryClient()
    const scratchpad = makeStream("stream_pad", { type: "scratchpad", visibility: "private", agentBotId: "bot_desk" })
    await db.streams.put({ ...scratchpad, lastMessagePreview: null, _cachedAt: Date.now() })
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        streams: [scratchpad] as never,
        streamMemberships: [
          { streamId: scratchpad.id, memberId: "user_1", notificationLevel: null, joinedAt: scratchpad.createdAt },
        ],
      })
    )
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("stream:updated", {
      workspaceId: "ws_1",
      streamId: scratchpad.id,
      stream: { ...scratchpad, companionMode: "on", agentBotId: null },
    })

    expect({
      stored: (await db.streams.get(["ws_1", scratchpad.id]))?.agentBotId,
      cached: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streams[0]?.agentBotId,
    }).toEqual({ stored: null, cached: null })
    cleanup()
  })

  it("should replace a bot's session starter on a heartbeat and drop it when it goes offline", async () => {
    const queryClient = new QueryClient()
    const stale = {
      botId: "bot_desk",
      runtimeKind: "t3code" as const,
      lastSeenAt: "2026-12-01T08:00:00.000Z",
      commands: [],
      startModel: null,
      startThinkingLevel: null,
    }
    const other = {
      botId: "bot_pi",
      runtimeKind: "pi-local" as const,
      lastSeenAt: "2026-12-01T08:00:00.000Z",
      commands: [],
      startModel: null,
      startThinkingLevel: null,
    }
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({
        sessionStarters: [
          { ...stale, modelSuggestions: [] },
          { ...other, modelSuggestions: [] },
        ],
      })
    )
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
    const starters = () =>
      queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.sessionStarters

    const fresh = { ...stale, lastSeenAt: "2026-12-01T08:04:00.000Z", modelSuggestions: [] }
    await emitAsync("bot_runtime:session_starter", { workspaceId: "ws_1", botId: "bot_desk", starter: fresh })
    const afterHeartbeat = starters()
    await emitAsync("bot_runtime:session_starter", { workspaceId: "ws_1", botId: "bot_desk", starter: null })

    expect({ afterHeartbeat, afterOffline: starters() }).toEqual({
      afterHeartbeat: [{ ...other, modelSuggestions: [] }, fresh],
      afterOffline: [{ ...other, modelSuggestions: [] }],
    })
    cleanup()
  })

  it("should toast each encrypted-scratchpad notice in the bot's name and ignore other workspaces", async () => {
    const error = vi.spyOn(toast, "error").mockReturnValue("e1")
    await db.bots.put(makeAgentBot("ws_1", "bot_desk", { name: "Desk Box" }))
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
    const notice = { workspaceId: "ws_1", streamId: "stream_enc", botId: "bot_desk" }

    await emitAsync("bot_runtime:notice", { ...notice, notice: "missing_session_link", detail: null })
    await emitAsync("bot_runtime:notice", {
      ...notice,
      notice: "session_start_failed",
      detail: "Pi does not offer the model x.",
    })
    await emitAsync("bot_runtime:notice", {
      ...notice,
      botId: "bot_gone",
      notice: "session_start_failed",
      detail: null,
    })
    await emitAsync("bot_runtime:notice", {
      ...notice,
      workspaceId: "ws_other",
      notice: "missing_session_link",
      detail: null,
    })

    const missed = "bot-runtime-notice:stream_enc:missing_session_link"
    const failed = "bot-runtime-notice:stream_enc:session_start_failed"
    expect(error.mock.calls).toEqual([
      ["Desk Box isn't connected here and missed your message. Send it again once it is.", { id: missed }],
      [
        "Desk Box couldn't start. Send your message again to retry.",
        { id: failed, description: "Pi does not offer the model x." },
      ],
      ["Your agent couldn't start. Send your message again to retry.", { id: failed, description: undefined }],
    ])
    cleanup()
  })

  it("should fold a machine's multi-line failure log into one short line when a session cannot start", async () => {
    const error = vi.spyOn(toast, "error").mockReturnValue("e1")
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
    const tail = Array.from({ length: 80 }, (_, i) => `line ${i}: pi exited`).join("\n")

    await emitAsync("bot_runtime:notice", {
      workspaceId: "ws_1",
      streamId: "stream_enc",
      botId: "bot_desk",
      notice: "session_start_failed",
      detail: `pi exited with code 1\n\n\`\`\`\n${tail}\n\`\`\``,
    })

    const description = (error.mock.lastCall?.[1] as { description: string }).description
    expect({
      startsWithReason: description.startsWith("pi exited with code 1 line 0: pi exited line 1"),
      singleLine: !description.includes("\n") && !description.includes("```"),
      length: [...description].length,
    }).toEqual({ startsWithReason: true, singleLine: true, length: 281 })
    cleanup()
  })

  it("should leave the stored starter alone on a heartbeat that only moves its last-seen time a little", async () => {
    const stored = {
      botId: "bot_desk",
      runtimeKind: "t3code" as const,
      lastSeenAt: "2026-12-01T08:00:00.000Z",
      modelSuggestions: [],
      commands: [],
      startModel: null,
      startThinkingLevel: null,
    }
    await db.workspaceMetadata.put({
      id: "ws_1",
      workspaceId: "ws_1",
      emojis: [],
      emojiWeights: {},
      commands: [],
      sessionStarters: [stored],
      _cachedAt: 1,
    })
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
    const heartbeat = (lastSeenAt: string) =>
      emitAsync("bot_runtime:session_starter", {
        workspaceId: "ws_1",
        botId: "bot_desk",
        starter: { ...stored, lastSeenAt },
      })
    const storedLastSeen = async () => (await db.workspaceMetadata.get("ws_1"))?.sessionStarters?.[0]?.lastSeenAt

    await heartbeat("2026-12-01T08:01:00.000Z")
    const afterNextHeartbeat = await storedLastSeen()
    await heartbeat("2026-12-01T08:03:00.000Z")

    expect({ afterNextHeartbeat, afterHalfTheWindow: await storedLastSeen() }).toEqual({
      afterNextHeartbeat: "2026-12-01T08:00:00.000Z",
      afterHalfTheWindow: "2026-12-01T08:03:00.000Z",
    })
    await db.workspaceMetadata.clear()
    cleanup()
  })

  it("should store a heartbeat whose session commands changed, however soon it comes", async () => {
    const stored = {
      botId: "bot_desk",
      runtimeKind: "t3code" as const,
      lastSeenAt: "2026-12-01T08:00:00.000Z",
      modelSuggestions: [],
      commands: [],
      startModel: null,
      startThinkingLevel: null,
    }
    await db.workspaceMetadata.put({
      id: "ws_1",
      workspaceId: "ws_1",
      emojis: [],
      emojiWeights: {},
      commands: [],
      sessionStarters: [stored],
      _cachedAt: 1,
    })
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)
    const thinking = { name: "thinking", description: "Set the thinking level", kind: "bot-runtime" as const }

    await emitAsync("bot_runtime:session_starter", {
      workspaceId: "ws_1",
      botId: "bot_desk",
      starter: { ...stored, lastSeenAt: "2026-12-01T08:00:10.000Z", commands: [thinking] },
    })

    expect((await db.workspaceMetadata.get("ws_1"))?.sessionStarters?.[0]?.commands).toEqual([thinking])
    await db.workspaceMetadata.clear()
    cleanup()
  })

  it("should store a heartbeat whose start model or thinking level changed, however soon it comes", async () => {
    const stored = {
      botId: "bot_desk",
      runtimeKind: "t3code" as const,
      lastSeenAt: "2026-12-01T08:00:00.000Z",
      modelSuggestions: [],
      commands: [],
      startModel: "model-a",
      startThinkingLevel: null,
    }
    await db.workspaceMetadata.put({
      id: "ws_1",
      workspaceId: "ws_1",
      emojis: [],
      emojiWeights: {},
      commands: [],
      sessionStarters: [stored],
      _cachedAt: 1,
    })
    const queryClient = new QueryClient()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("bot_runtime:session_starter", {
      workspaceId: "ws_1",
      botId: "bot_desk",
      starter: { ...stored, lastSeenAt: "2026-12-01T08:00:10.000Z", startModel: "model-b", startThinkingLevel: "high" },
    })

    const starter = (await db.workspaceMetadata.get("ws_1"))?.sessionStarters?.[0]
    expect({ startModel: starter?.startModel, startThinkingLevel: starter?.startThinkingLevel }).toEqual({
      startModel: "model-b",
      startThinkingLevel: "high",
    })
    await db.workspaceMetadata.clear()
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
      expect(state?.unreadCounts.stream_1).toBe(4)
      const readState = await db.streamReadState.get("ws_1:stream_1")
      expect(readState?.lastReadSequence).toBe("40")
      expect(readState?.lastReadEventId).toBe("evt_4")
    })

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
        const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
        expect(bootstrap?.streamReadState?.stream_1).toMatchObject({
          lastReadEventId: "evt_10",
          lastReadSequence: "100",
        })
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

      emit("stream:read_all", {
        workspaceId: "ws_1",
        authorId: "member_1",
        streamIds: ["stream_1"],
        reads: [{ streamId: "stream_1", lastReadOrdinal: 10 }],
        frontiers: [FRONTIER],
      })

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
  })

  it("applies gate-dispatched saved/scheduled catch-up replays to IDB", async () => {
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

    await vi.waitFor(async () => {
      expect(await db.savedMessages.get("saved_replay")).toBeTruthy()
      expect(await db.scheduledMessages.get("sched_replay")).toBeTruthy()
    })

    cleanup()
    gate.dispose()
  })

  it("applies a gate-dispatched notification-level catch-up replay to IDB", async () => {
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
      expect((await db.unreadState.get("ws_1"))?.mutedStreamIds).toContain("stream_1")
    })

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

  it("invalidates the memo search queries when a memo:created event lands", () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emit } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    emit("memo:created", { workspaceId: "ws_1", streamId: "stream_1", memoId: "memo_1" })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: memoKeys.searches("ws_1") })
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
    expect(invalidate).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: [...conversationKeys.all, "workspaceList", "ws_1"] })
    )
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
        purpose: "persona_test",
        createdBy: "member_1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        archivedAt: null,
      },
    })

    await Promise.resolve()

    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(cached?.streams.some((s) => s.id === "stream_persona_test")).toBe(false)
    expect(await db.streamMemberships.get("ws_1:stream_persona_test")).toBeUndefined()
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

  it("should invalidate the workspace bootstrap when feature_flags:updated arrives before the bootstrap is cached", async () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream: vi.fn(),
      refreshWorkspace: vi.fn(),
    })

    await emitAsync("feature_flags:updated", {
      workspaceId: "ws_1",
      targetUserId: "member_1",
      overrides: { newComposer: "on" },
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: workspaceKeys.bootstrap("ws_1") })
    cleanup()
  })

  it("should keep a persona-test scratchpad out of the sidebar cache and IDB when stream:member_added lands", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      workspaceKeys.bootstrap("ws_1"),
      makeBootstrap({ users: [makeWorkspaceUser()], streams: [], streamMemberships: [] })
    )
    const subscribeStream = vi.fn()
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, {
      getCurrentStreamId: () => undefined,
      getCurrentUser: () => ({ id: "workos_1" }),
      subscribeStream,
      refreshWorkspace: vi.fn(),
    })

    await emitAsync("stream:member_added", {
      workspaceId: "ws_1",
      streamId: "stream_persona_test",
      memberId: "member_1",
      stream: makeStream("stream_persona_test", {
        type: "scratchpad",
        visibility: "private",
        purpose: "persona_test",
        createdBy: "member_1",
      }),
      event: { actorType: "user" },
    })

    expect({
      cachedIds: queryClient
        .getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
        ?.streams.map((s) => s.id),
      membership: await db.streamMemberships.get("ws_1:stream_persona_test"),
      stream: await db.streams.get(["ws_1", "stream_persona_test"]),
      subscribed: subscribeStream.mock.calls,
    }).toEqual({ cachedIds: [], membership: undefined, stream: undefined, subscribed: [] })
    cleanup()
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

    emit("stream:read", {
      workspaceId: "ws_1",
      authorId: "member_1",
      streamId: "stream_1",
      lastReadEventId: "event_old",
      lastReadSequence: "10",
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

  it("should keep board rootArchived and descendant archivedAncestor when stream:unarchived lands under a still-archived cached ancestor", async () => {
    await db.conversations.clear()
    await db.streams.clear()
    await db.streams.put({ ...makeStream("chan_root", { archivedAt: "2026-01-01T00:00:00Z" }), _cachedAt: Date.now() })
    await seedBoardRow("conv_in_thread", "ws_1", "thread_mid", "chan_root")
    await db.conversations.update(["ws_1", "conv_in_thread"], { rootArchived: true })
    const sealed = { streamId: "thread_mid", archivedAt: "2026-02-01T00:00:00Z" }
    const queryClient = new QueryClient()
    queryClient.setQueryData(
      streamKeys.bootstrap("ws_1", "thread_deep"),
      makeStreamBootstrap("thread_deep", { archivedAncestor: sealed })
    )
    const { socket, emitAsync } = createTestSocket()
    const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

    await emitAsync("stream:unarchived", {
      workspaceId: "ws_1",
      streamId: "thread_mid",
      stream: makeStream("thread_mid", {
        type: "thread",
        parentStreamId: "chan_root",
        rootStreamId: "chan_root",
        archivedAt: null,
      }),
      threadStreamIds: ["thread_deep"],
    })

    expect({
      rootArchived: (await db.conversations.get(["ws_1", "conv_in_thread"]))?.rootArchived,
      archivedAncestor: queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "thread_deep"))
        ?.archivedAncestor,
    }).toEqual({ rootArchived: true, archivedAncestor: sealed })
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

  it("applies stream:read absolute positions — newer messages stay unread", async () => {
    const queryClient = new QueryClient()
    await seedCounterFixture(queryClient)
    const { emit, cleanup } = register(queryClient)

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
    emit("activity:created", payload)
    emit("activity:created", payload)

    let bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap).toMatchObject({
      mentionCounts: { stream_1: 2 },
      activityCounts: { stream_1: 2 },
      unreadActivityCount: 3,
    })

    emit("activity:created", { ...payload, activity: { ...payload.activity, id: "act_2", messageId: "msg_2" } })
    bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.activityCounts.stream_1).toBe(3)
    expect(bootstrap?.unreadActivityCount).toBe(4)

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
  it("applyWorkspaceBootstrap heals a drifted stream even when another stream keeps the local row fresh", async () => {
    const fetchStartedAt = Date.now() - 1000
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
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

  beforeEach(() => {
    resetAgentActivityStore()
  })

  it("upserts on started, resolving the channel root, and removes on completed", async () => {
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

    await emitAsync("agent_session:completed", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_1" } },
    })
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

  it.each([
    {
      event: "agent_session:activity_started",
      payload: {
        sessionId: "sess_early",
        triggerMessageId: "msg_trigger",
        personaName: "Ariadne",
        threadStreamId: "stream_thr_missing",
        parentMessageId: "msg_parent",
      },
    },
    {
      event: "agent_session:progress",
      payload: {
        workspaceId: "ws_1",
        streamId: "stream_thr_missing",
        sessionId: "sess_early",
        triggerMessageId: "msg_trigger",
        personaName: "Ariadne",
        stepCount: 1,
        messageCount: 0,
        currentStepType: "thinking",
        parentMessageId: "msg_parent",
      },
    },
  ])(
    "should light the parent anchor when $event arrives before the thread row is in IDB",
    async ({ event, payload }) => {
      const queryClient = new QueryClient()
      const { socket, emitAsync } = createTestSocket()
      const cleanup = registerWorkspaceSocketHandlers(socket, "ws_1", queryClient, handlerRefs)

      await emitAsync(event, payload)

      expect(
        getAgentActivityForAnchor("ws_1", "msg_parent").map((s) => ({
          sessionId: s.sessionId,
          streamId: s.streamId,
          rootStreamId: s.rootStreamId,
        }))
      ).toEqual([{ sessionId: "sess_early", streamId: "stream_thr_missing", rootStreamId: "stream_thr_missing" }])

      cleanup()
    }
  )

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

    await emitAsync("agent_session:completed", {
      workspaceId: "ws_1",
      streamId: "stream_ch",
      event: { payload: { sessionId: "sess_slow" } },
    })
    expect(getAgentSession("ws_1", "sess_slow")).toBeUndefined()

    resolveDecrypt("Planning queries…")
    await pending
    await Promise.resolve()
    expect(getAgentSession("ws_1", "sess_slow")).toBeUndefined()

    decrypt.mockRestore()
    cleanup()
  })
})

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
    model: "anthropic/claude-sonnet-5",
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
  const GUEST_PERMISSIONS: WorkspacePermissionSlug[] = []
  const MEMBER_PERMISSIONS = [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE]

  const person = (id: string): User => ({ ...makeWorkspaceUser(), id, workosUserId: null, slug: id, name: id })
  const self = makeWorkspaceUser() as User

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

  const sortedById = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id))
  const storedUsers = async () => sortedById(await db.workspaceUsers.toArray())
  const stored = (users: User[]) => sortedById(users).map((user) => ({ ...user, _cachedAt: expect.any(Number) }))

  let listUsers: MockInstance<typeof workspacesApi.listUsers>

  function register(viewerPermissions: WorkspacePermissionSlug[], users: User[] = [self]) {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap({ users, viewerPermissions }))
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

  beforeEach(() => {
    listUsers = vi.spyOn(workspacesApi, "listUsers")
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
    const { emit, cleanup, bootstrapUsers } = register(GUEST_PERMISSIONS, [self, known, gone])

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
    const { emit, cleanup } = register(GUEST_PERMISSIONS)

    emit(event, payload())

    await vi.waitFor(async () => expect(await storedUsers()).toEqual(stored([self, newcomer])))
    expect(listUsers).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it("should leave every cache unchanged and request again when writing the roster fails", async () => {
    const newcomer = person("usr_new")
    listUsers.mockResolvedValue([self, newcomer])
    const bulkPut = vi.spyOn(db.workspaceUsers, "bulkPut").mockRejectedValueOnce(new Error("quota exceeded"))
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const { emit, cleanup, bootstrapUsers } = register(GUEST_PERMISSIONS)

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

  it("should not resurrect a removed user when a workspace_user:removed arrives while the request is in flight", async () => {
    const leaver = person("usr_leaver")
    const newcomer = person("usr_new")
    await db.workspaceUsers.bulkPut([self, leaver].map((user) => ({ ...user, _cachedAt: OLD })))
    const first = deferred<User[]>()
    const second = deferred<User[]>()
    listUsers.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { emit, emitAsync, cleanup, bootstrapUsers } = register(GUEST_PERMISSIONS, [self, leaver])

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

  it("should not request the roster for any trigger when the viewer holds workspace:browse", () => {
    const { emit, cleanup } = register(MEMBER_PERMISSIONS)

    emit("stream:member_added", memberAdded("usr_new"))
    emit("stream:member_added", memberAdded(self.id))
    emit("stream:member_joined", memberJoined("usr_new"))
    emit("stream:activity", activity("usr_new"))

    expect(listUsers).not.toHaveBeenCalled()
    cleanup()
  })
})
