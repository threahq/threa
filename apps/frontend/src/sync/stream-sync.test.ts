import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import { db, type CachedEvent } from "@/db"
import {
  applyStreamBootstrap,
  getLatestPersistedSequence,
  getPersistedTail,
  optimisticReplyCountUpdate,
  preserveBakedInAppData,
  registerStreamSocketHandlers,
  toCachedStreamBootstrap,
  updateMessageEvent,
  updateMemoEmbedSummary,
  type CachedStreamBootstrap,
} from "./stream-sync"
import { streamKeys } from "@/hooks/use-streams"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { labelKeys } from "@/hooks/use-labels"
import { unsharedReferenceKeys } from "@/hooks/use-unshared-references"
import { delegationKeys } from "@/hooks/use-stream-delegations"
import { subagentKeys } from "@/hooks/use-subagent-run"
import { agentOutcomeKeys } from "@/hooks/use-agent-outcomes"
import { commandsApi } from "@/api"
import { clearDecryptCache, getCachedDecryption } from "@/lib/crypto/decrypt-cache"
import { applyStreamReadOrdinal } from "./unread-counters"
import { sharedMessageSlotKey } from "@threahq/types"
import { resetAgentActivityStore, getAgentSession, upsertAgentSession } from "@/stores/agent-activity-store"
import type {
  AttachmentSummary,
  BotRuntimePresenceSummary,
  LinkPreviewSummary,
  Stream,
  SharedMessageSlot,
  SlotMap,
  StreamBootstrap,
  StreamEvent,
  StreamMember,
  ThreadSummary,
  WorkspaceBootstrap,
} from "@threahq/types"

// With fake-indexeddb loaded in test setup, Dexie works against a real
// in-memory IndexedDB. No mocks needed — tests exercise actual queries.

function makeEvent(overrides: Partial<StreamEvent> & { id: string; streamId: string; sequence: string }): StreamEvent {
  return {
    eventType: "message_created",
    payload: { messageId: overrides.id, contentMarkdown: "test" },
    actorId: "user_1",
    actorType: "user",
    createdAt: new Date().toISOString(),
    ...overrides,
  }
}

function makeBootstrap(events: StreamEvent[], streamId: string): StreamBootstrap {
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
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      archivedAt: null,
    },
    events,
    members: [],
    botMemberIds: [],
    connectedWorkspaces: [],
    membership: null as unknown as StreamBootstrap["membership"],
    latestSequence: events.length > 0 ? events[events.length - 1].sequence : "0",
    hasOlderEvents: false,
    syncMode: "replace",
    unreadCount: 0,
    mentionCount: 0,
    activityCount: 0,
  }
}

describe("applyStreamBootstrap (real IndexedDB)", () => {
  beforeEach(async () => {
    resetAgentActivityStore()
    await db.events.clear()
    await db.streams.clear()
    await db.pendingMessages.clear()
  })

  it("preserves a socket-delivered event that arrived during the bootstrap fetch (race condition)", async () => {
    const streamId = "stream_race"

    // Simulate: socket handler wrote event X to IDB while bootstrap was in flight
    const socketEvent = makeEvent({ id: "evt_X", streamId, sequence: "200" })
    await db.events.put({ ...socketEvent, workspaceId: "ws_1", _sequenceNum: 200, _cachedAt: Date.now() })

    // Bootstrap returns events A(100) and B(150) — snapshot taken before X existed
    const bootstrapEvents = [
      makeEvent({ id: "evt_A", streamId, sequence: "100" }),
      makeEvent({ id: "evt_B", streamId, sequence: "150" }),
    ]
    const bootstrap = makeBootstrap(bootstrapEvents, streamId)

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    // All three events must be in IDB
    const allEvents = await db.events.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()
    const ids = allEvents.map((e) => e.id).sort()
    expect(ids).toEqual(["evt_A", "evt_B", "evt_X"])
  })

  it("hands back the newer count and title IndexedDB kept over an older snapshot", async () => {
    const streamId = "stream_revision"
    const bootstrap = makeBootstrap([], streamId)
    const newer = { displayName: "new title", displayNameRevision: 4, messageCount: 12, messageCountRevision: 12 }
    await db.streams.put({ ...bootstrap.stream, ...newer, _cachedAt: Date.now() })
    bootstrap.stream = {
      ...bootstrap.stream,
      displayName: "old title",
      displayNameRevision: 2,
      messageCount: 9,
      messageCountRevision: 9,
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect({ envelope: bootstrap.stream, stored: await db.streams.get(["ws_1", streamId]) }).toMatchObject({
      envelope: newer,
      stored: newer,
    })
  })

  it("does not regress live progress from a bootstrap start snapshot", async () => {
    const streamId = "stream_running_agent"
    upsertAgentSession("ws_1", {
      sessionId: "session_running",
      streamId,
      rootStreamId: streamId,
      personaName: "Ariadne",
      startedAt: "2026-08-27T11:24:59.119Z",
      stepCount: 4,
      messageCount: 1,
    })
    const started = makeEvent({
      id: "evt_started",
      streamId,
      sequence: "1",
      eventType: "agent_session:started",
      payload: {
        sessionId: "session_running",
        personaId: "persona_ariadne",
        personaName: "Ariadne",
        triggerMessageId: "msg_trigger",
        stepCount: 2,
        messageCount: 0,
        startedAt: "2026-08-27T11:24:59.119Z",
      },
    })

    await applyStreamBootstrap("ws_1", streamId, makeBootstrap([started], streamId))

    expect(getAgentSession("ws_1", "session_running")).toMatchObject({ stepCount: 4, messageCount: 1 })
  })

  it("preserves events from previous sessions (IDB is append-only)", async () => {
    const streamId = "stream_prev"

    // Old event from a previous session
    const oldEvent = makeEvent({ id: "evt_old", streamId, sequence: "50" })
    await db.events.put({ ...oldEvent, workspaceId: "ws_1", _sequenceNum: 50, _cachedAt: Date.now() - 86400000 })

    const bootstrap = makeBootstrap([makeEvent({ id: "evt_A", streamId, sequence: "100" })], streamId)

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect(await db.events.get(["ws_1", "evt_old"])).toBeDefined()
    expect(await db.events.get(["ws_1", "evt_A"])).toBeDefined()
  })

  it("prunes stale cached events that fall inside the fetched bootstrap window", async () => {
    const streamId = "stream_stale_window"

    await db.events.bulkPut([
      {
        ...makeEvent({ id: "evt_old_page", streamId, sequence: "50" }),
        workspaceId: "ws_1",
        _sequenceNum: 50,
        _cachedAt: Date.now() - 1000,
      },
      {
        ...makeEvent({
          id: "evt_ghost",
          streamId,
          sequence: "120",
          payload: { messageId: "evt_ghost", contentMarkdown: "ghost bot message" },
        }),
        workspaceId: "ws_1",
        _sequenceNum: 120,
        _cachedAt: Date.now() - 1000,
      },
      {
        ...makeEvent({ id: "evt_socket_new", streamId, sequence: "200" }),
        workspaceId: "ws_1",
        _sequenceNum: 200,
        _cachedAt: Date.now(),
      },
    ])

    const bootstrap = makeBootstrap(
      [makeEvent({ id: "evt_A", streamId, sequence: "100" }), makeEvent({ id: "evt_B", streamId, sequence: "150" })],
      streamId
    )

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect(await db.events.get(["ws_1", "evt_old_page"])).toBeDefined()
    expect(await db.events.get(["ws_1", "evt_A"])).toBeDefined()
    expect(await db.events.get(["ws_1", "evt_B"])).toBeDefined()
    expect(await db.events.get(["ws_1", "evt_socket_new"])).toBeDefined()
    expect(await db.events.get(["ws_1", "evt_ghost"])).toBeUndefined()
  })

  it("removes stale optimistic events (temp_*) not in the send queue", async () => {
    const streamId = "stream_stale"

    // Stale optimistic event — NOT in pendingMessages
    await db.events.put({
      id: "temp_stale",
      workspaceId: "ws_1",
      streamId,
      sequence: "999",
      _sequenceNum: 999,
      eventType: "message_created",
      payload: {},
      actorId: null,
      actorType: null,
      createdAt: new Date().toISOString(),
      _status: "pending",
      _cachedAt: Date.now(),
    })

    const bootstrap = makeBootstrap([makeEvent({ id: "evt_A", streamId, sequence: "100" })], streamId)
    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect(await db.events.get(["ws_1", "temp_stale"])).toBeUndefined()
    expect(await db.events.get(["ws_1", "evt_A"])).toBeDefined()
  })

  it("keeps a sent optimistic row whose send landed after the bootstrap fetch started", async () => {
    const streamId = "stream_sent_after_fetch"
    const fetchStartedAt = Date.now() - 1_000
    await db.events.put({
      id: "temp_sent_unechoed",
      workspaceId: "ws_1",
      streamId,
      sequence: "999",
      _sequenceNum: 999,
      eventType: "message_created",
      payload: {},
      actorId: null,
      actorType: null,
      createdAt: new Date().toISOString(),
      _status: "pending",
      _sentAt: fetchStartedAt + 500,
      _cachedAt: Date.now(),
    })

    const bootstrap = makeBootstrap([makeEvent({ id: "evt_A", streamId, sequence: "100" })], streamId)
    await applyStreamBootstrap("ws_1", streamId, bootstrap, { fetchStartedAt })

    expect(await db.events.get(["ws_1", "temp_sent_unechoed"])).toMatchObject({ streamId, _status: "pending" })
    expect(await db.events.get(["ws_1", "evt_A"])).toBeDefined()
  })

  it("preserves payload fields from a socket update when the bootstrap omits them", async () => {
    // Backend bootstrap takes getThreadsWithReplyCounts and getThreadSummaries
    // as separate non-transactional snapshots. If a reply commits between
    // them, the bootstrap can include threadId+replyCount but omit
    // threadSummary. Meanwhile the thread:updated socket handler has already
    // written the full threadSummary into IDB. Per-field merge must keep the
    // socket-written threadSummary in place.
    const streamId = "stream_merge_omit"

    const threadSummary = {
      participants: [{ id: "user_2", name: "Alice", avatarUrl: null }],
      latestReply: {
        actor: { id: "user_2", name: "Alice", avatarUrl: null },
        contentMarkdown: "first reply",
      },
      lastReplyAt: new Date().toISOString(),
    }

    await db.events.put({
      ...makeEvent({
        id: "evt_parent",
        streamId,
        sequence: "100",
        payload: {
          messageId: "evt_parent",
          contentMarkdown: "parent",
          threadId: "stream_thread",
          replyCount: 1,
          threadSummary,
        },
      }),
      workspaceId: "ws_1",
      _sequenceNum: 100,
      _cachedAt: Date.now(),
    })

    const bootstrap = makeBootstrap(
      [
        makeEvent({
          id: "evt_parent",
          streamId,
          sequence: "100",
          payload: {
            messageId: "evt_parent",
            contentMarkdown: "parent",
            threadId: "stream_thread",
            replyCount: 1,
            // threadSummary deliberately missing — snapshot race
          },
        }),
      ],
      streamId
    )

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    const merged = await db.events.get(["ws_1", "evt_parent"])
    expect(merged?.payload).toMatchObject({
      threadId: "stream_thread",
      replyCount: 1,
      threadSummary,
    })
  })

  it("preserves a row whose _patchedAt is newer than the bootstrap snapshot (stale-but-present field)", async () => {
    // CodeRabbit's race: bootstrap CARRIES a value for a field that the
    // socket already updated more recently (e.g. reactions enrichment ran
    // before a reaction:added committed; bootstrap therefore ships an
    // older reactions map than what's in IDB). Per-field merge alone would
    // overwrite the fresher value because bootstrap "wins" on the spread.
    // The freshness watermark catches this case: existing._patchedAt is
    // greater than snapshotMs, so the merge is skipped entirely.
    const streamId = "stream_freshness_skip"

    const snapshotAt = new Date(Date.now() - 1000).toISOString()
    const fresherPatchAt = Date.now() // socket patch happened after the snapshot

    await db.events.put({
      ...makeEvent({
        id: "evt_M",
        streamId,
        sequence: "100",
        payload: {
          messageId: "evt_M",
          contentMarkdown: "react to me",
          // The reaction the socket just added — bootstrap doesn't know yet.
          reactions: { "🎉": ["user_2"] },
        },
      }),
      workspaceId: "ws_1",
      _sequenceNum: 100,
      _cachedAt: fresherPatchAt,
      _patchedAt: fresherPatchAt,
    })

    const bootstrap = {
      ...makeBootstrap(
        [
          makeEvent({
            id: "evt_M",
            streamId,
            sequence: "100",
            payload: {
              messageId: "evt_M",
              contentMarkdown: "react to me",
              // Stale enrichment — empty reactions, taken before the patch.
              reactions: {},
            },
          }),
        ],
        streamId
      ),
      snapshotAt,
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    const merged = await db.events.get(["ws_1", "evt_M"])
    expect((merged?.payload as { reactions: Record<string, string[]> }).reactions).toEqual({ "🎉": ["user_2"] })
  })

  it("preserves optimistic events that are still in the send queue", async () => {
    const streamId = "stream_pending"

    // Optimistic event — still in pendingMessages
    await db.events.put({
      id: "temp_pending",
      workspaceId: "ws_1",
      streamId,
      sequence: "999",
      _sequenceNum: 999,
      eventType: "message_created",
      payload: {},
      actorId: null,
      actorType: null,
      createdAt: new Date().toISOString(),
      _status: "pending",
      _cachedAt: Date.now(),
    })
    await db.pendingMessages.add({
      clientId: "temp_pending",
      workspaceId: "ws_1",
      streamId,
      content: "hello",
      contentFormat: "markdown",
      createdAt: Date.now(),
      retryCount: 0,
    })

    const bootstrap = makeBootstrap(
      [makeEvent({ id: "evt_A", streamId, sequence: "100", createdAt: "2020-01-01T00:00:00.000Z" })],
      streamId
    )
    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect((await db.events.get(["ws_1", "temp_pending"]))?._anchorSequenceNum).toBe(100)
    expect(await db.events.get(["ws_1", "evt_A"])).toBeDefined()
  })

  it("collapses an optimistic row when the bootstrap carries its server copy (reload-during-send race)", async () => {
    const streamId = "stream_reload_race"

    // State a reload leaves behind when it interrupts the send pipeline after
    // the server committed: the optimistic event AND its outbox row survive in
    // IDB, the message:created echo was lost with the old page, and the
    // queue's re-send hits the backend's idempotent replay (no new event → no
    // echo ever). The bootstrap is the only remaining reconciliation point.
    await db.events.put({
      id: "temp_reload",
      workspaceId: "ws_1",
      streamId,
      sequence: "1752350000000", // optimistic rows use Date.now() — sorts after every real event
      _sequenceNum: 1752350000000,
      eventType: "message_created",
      payload: { messageId: "temp_reload", contentMarkdown: "hello" },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _status: "pending",
      _cachedAt: Date.now(),
    })
    await db.pendingMessages.add({
      clientId: "temp_reload",
      workspaceId: "ws_1",
      streamId,
      content: "hello",
      contentFormat: "markdown",
      createdAt: Date.now(),
      retryCount: 0,
    })

    const serverCopy = makeEvent({ id: "evt_real", streamId, sequence: "100" })
    serverCopy.payload = { messageId: "msg_1", contentMarkdown: "hello", clientMessageId: "temp_reload" }
    await applyStreamBootstrap("ws_1", streamId, makeBootstrap([serverCopy], streamId))

    expect(await db.events.get(["ws_1", "evt_real"])).toBeDefined()
    expect(await db.events.get(["ws_1", "temp_reload"])).toBeUndefined()
    expect(await db.pendingMessages.get("temp_reload")).toBeUndefined()
  })

  it("appends reconnect catch-up events without pruning the existing visible window", async () => {
    const streamId = "stream_append"
    const initialBootstrap = makeBootstrap(
      [makeEvent({ id: "evt_A", streamId, sequence: "100" }), makeEvent({ id: "evt_B", streamId, sequence: "150" })],
      streamId
    )
    await applyStreamBootstrap("ws_1", streamId, initialBootstrap)

    const appendBootstrap = {
      ...makeBootstrap([makeEvent({ id: "evt_C", streamId, sequence: "200" })], streamId),
      syncMode: "append" as const,
      latestSequence: "200",
    }

    await applyStreamBootstrap("ws_1", streamId, appendBootstrap)

    const allEvents = await db.events.where("[workspaceId+streamId]").equals(["ws_1", streamId]).sortBy("_sequenceNum")
    expect(allEvents.map((event) => event.id)).toEqual(["evt_A", "evt_B", "evt_C"])
  })

  it("keeps E2E ciphertext + envelope at rest in IDB (no sync-time decrypt)", async () => {
    // Phase 3.5: bootstrap no longer decrypts E2E payloads at write time. The
    // wire shape (placeholder + ciphertext + envelope) must round-trip into
    // db.events unchanged so the render-time cache is the only surface that
    // ever holds plaintext.
    const streamId = "stream_e2e_atrest"
    const e2eEvent = makeEvent({
      id: "evt_e2e",
      streamId,
      sequence: "100",
      payload: {
        messageId: "msg_e2e",
        contentMarkdown: "​",
        ciphertext: "base64-ciphertext",
        envelope: { kdfParams: { alg: "argon2id" } },
      },
    })

    await applyStreamBootstrap("ws_1", streamId, makeBootstrap([e2eEvent], streamId))

    const persisted = await db.events.get(["ws_1", e2eEvent.id])
    const payload = persisted?.payload as {
      contentMarkdown: string
      ciphertext?: string
      envelope?: unknown
    }
    expect(payload.contentMarkdown).toBe("​")
    expect(payload.ciphertext).toBe("base64-ciphertext")
    expect(payload.envelope).toEqual({ kdfParams: { alg: "argon2id" } })
  })

  it("derives the reconnect cursor from the latest persisted non-optimistic event", async () => {
    const streamId = "stream_cursor"
    await db.events.bulkPut([
      {
        ...makeEvent({ id: "evt_real", streamId, sequence: "200" }),
        workspaceId: "ws_1",
        _sequenceNum: 200,
        _cachedAt: Date.now(),
      },
      {
        ...makeEvent({ id: "temp_pending", streamId, sequence: `${Date.now()}` }),
        workspaceId: "ws_1",
        _sequenceNum: Date.now(),
        _status: "pending",
        _cachedAt: Date.now(),
      },
    ])

    expect(await getLatestPersistedSequence("ws_1", streamId)).toBe("200")
  })
})

describe("applyStreamBootstrap — per-stream unread count", () => {
  beforeEach(async () => {
    await Promise.all([db.unreadState.clear(), db.events.clear(), db.streams.clear()])
  })

  it("publishes the stream bootstrap count for access-without-membership viewers", async () => {
    const streamId = "stream_public"
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: {},
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: {},
      mutedStreamIds: [],
      counterTouchedAt: {},
      _cachedAt: Date.now(),
    })
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      unreadCounts: {},
    } as WorkspaceBootstrap)
    const bootstrap = { ...makeBootstrap([], streamId), unreadCount: 4, messageCount: 6 }

    await applyStreamBootstrap("ws_1", streamId, bootstrap, { fetchStartedAt: Date.now(), queryClient })

    const state = await db.unreadState.get("ws_1")
    expect(state?.unreadCounts[streamId]).toBe(4)
    expect(state?.latestOrdinals?.[streamId]).toBe(6)
    expect(
      applyStreamReadOrdinal({ ...state!, unreadActivities: state?.unreadActivities ?? [] }, streamId, 3).unreadCounts[
        streamId
      ]
    ).toBe(3)
    const cached = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(cached?.unreadCounts[streamId]).toBe(4)
    expect(cached?.messageCounts?.[streamId]).toBe(6)
  })

  it("preserves a counter touched after the bootstrap request departed", async () => {
    const streamId = "stream_public"
    const fetchStartedAt = Date.now() - 100
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { [streamId]: 3 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: {},
      mutedStreamIds: [],
      counterTouchedAt: { [streamId]: Date.now() },
      _cachedAt: Date.now(),
    })

    await applyStreamBootstrap("ws_1", streamId, { ...makeBootstrap([], streamId), unreadCount: 1 }, { fetchStartedAt })

    expect((await db.unreadState.get("ws_1"))?.unreadCounts[streamId]).toBe(3)
  })
})

describe("applyStreamBootstrap — read-state freshness (stale response guard)", () => {
  // A bootstrap snapshot begun at T0 may apply its `readState` only when the
  // local frontier row was NOT touched at/after T0 (socket echo or optimistic
  // mutation). Operation order — not max(sequence) — decides, so an explicit
  // unread (a sanctioned downward move) can never be resurrected by a stale
  // response that was in flight when it landed.

  beforeEach(async () => {
    await Promise.all([db.events.clear(), db.streams.clear(), db.streamReadState.clear(), db.streamMemberships.clear()])
  })

  function membership(streamId: string): StreamMember {
    return {
      streamId,
      memberId: "member_1",
      notificationLevel: null,
      joinedAt: "2026-01-01T00:00:00.000Z",
    }
  }

  it("a stale response cannot restore E100 over an explicit unread (read_set E50) that landed during the fetch", async () => {
    const streamId = "stream_stale_restore"
    const fetchStartedAt = Date.now() - 5000

    // While the request was in flight, a stream:read_set echo SET the frontier
    // back to E50 and stamped the touched time.
    await db.streamReadState.put({
      id: `ws_1:${streamId}`,
      workspaceId: "ws_1",
      streamId,
      lastReadEventId: "evt_50",
      lastReadSequence: "50",
      lastReadAt: "2026-01-01T00:00:05.000Z",
      _cachedAt: Date.now() - 1000, // touched inside the fetch window
    })

    const bootstrap = {
      ...makeBootstrap([], streamId),
      membership: membership(streamId),
      readState: {
        lastReadEventId: "evt_100",
        lastReadSequence: "100",
        lastReadAt: "2026-01-01T00:00:01.000Z",
      },
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap, { fetchStartedAt })

    // Preserved EXACTLY — max(sequence) alone would have "restored" E100 (100 > 50).
    expect(await db.streamReadState.get(`ws_1:${streamId}`)).toMatchObject({
      lastReadEventId: "evt_50",
      lastReadSequence: "50",
      lastReadAt: "2026-01-01T00:00:05.000Z",
    })
    // The envelope carries the preserved row, so the per-stream query cache the
    // caller writes (toCachedStreamBootstrap) never publishes the stale snapshot.
    expect(bootstrap.readState).toEqual({
      lastReadEventId: "evt_50",
      lastReadSequence: "50",
      lastReadAt: "2026-01-01T00:00:05.000Z",
    })
  })

  it("a stale confirmed-ABSENT (null) response cannot delete a frontier touched during the fetch", async () => {
    const streamId = "stream_stale_absent"
    const fetchStartedAt = Date.now() - 5000

    await db.streamReadState.put({
      id: `ws_1:${streamId}`,
      workspaceId: "ws_1",
      streamId,
      lastReadEventId: "evt_50",
      lastReadSequence: "50",
      lastReadAt: "2026-01-01T00:00:05.000Z",
      _cachedAt: Date.now() - 1000,
    })

    const bootstrap = {
      ...makeBootstrap([], streamId),
      membership: membership(streamId),
      readState: null, // server snapshot predates the row: "no standalone row"
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap, { fetchStartedAt })

    // The member absence-delete semantics do NOT apply — the touched row stays.
    expect(await db.streamReadState.get(`ws_1:${streamId}`)).toMatchObject({
      lastReadEventId: "evt_50",
      lastReadSequence: "50",
    })
    expect(bootstrap.readState).toMatchObject({ lastReadEventId: "evt_50" })
  })
})

describe("updateMemoEmbedSummary", () => {
  const SUMMARY = {
    memoId: "memo_a",
    title: "Launch in June",
    knowledgeType: "decision" as const,
    memoType: "conversation" as const,
    tags: ["launch"],
    updatedAt: "2026-07-31T10:00:00.000Z",
  }

  async function seed(streamId: string, id: string, memoEmbeds: unknown) {
    await db.events.put({
      ...makeEvent({
        id,
        streamId,
        sequence: "100",
        payload: { messageId: `msg_${id}`, contentMarkdown: "cites a memo", memoEmbeds },
      }),
      workspaceId: "ws_1",
      _sequenceNum: 100,
      _cachedAt: Date.now(),
    })
  }

  beforeEach(async () => {
    await db.events.clear()
  })

  it("replaces the summary on every message citing that memo", async () => {
    const streamId = "stream_memo_patch"
    await seed(streamId, "evt_1", [{ ...SUMMARY, title: "Launch in May" }])
    await seed(streamId, "evt_2", [
      { memoId: "memo_other", title: "Untouched" },
      { ...SUMMARY, title: "Launch in May" },
    ])

    await updateMemoEmbedSummary("ws_1", streamId, SUMMARY)

    const first = await db.events.get(["ws_1", "evt_1"])
    expect((first?.payload as { memoEmbeds: Array<{ title: string }> }).memoEmbeds[0].title).toBe("Launch in June")
    const second = await db.events.get(["ws_1", "evt_2"])
    const embeds = (second?.payload as { memoEmbeds: Array<{ memoId: string; title: string }> }).memoEmbeds
    expect(embeds.map((e) => e.title)).toEqual(["Untouched", "Launch in June"])
  })
})

describe("updateMessageEvent", () => {
  beforeEach(async () => {
    await db.events.clear()
  })

  it("updates a message payload in place", async () => {
    const streamId = "stream_update"
    const messageId = "msg_1"
    await db.events.put({
      ...makeEvent({ id: "evt_1", streamId, sequence: "100", payload: { messageId, contentMarkdown: "hello" } }),
      workspaceId: "ws_1",
      _sequenceNum: 100,
      _cachedAt: Date.now(),
    })

    await updateMessageEvent("ws_1", streamId, messageId, (p) => ({ ...p, replyCount: 5 }))

    const event = await db.events.get(["ws_1", "evt_1"])
    expect((event?.payload as Record<string, unknown>).replyCount).toBe(5)
  })

  it("does not lose fields when multiple concurrent updates target the same message", async () => {
    const streamId = "stream_race_update"
    const messageId = "msg_race"
    await db.events.put({
      ...makeEvent({ id: "evt_race", streamId, sequence: "100", payload: { messageId, contentMarkdown: "hello" } }),
      workspaceId: "ws_1",
      _sequenceNum: 100,
      _cachedAt: Date.now(),
    })

    // Simulate the race that happens when messages:moved, stream:created and
    // thread:updated socket handlers all update the same parent message
    // concurrently. With the old read-then-update implementation the last
    // write would overwrite earlier ones and lose fields.
    await Promise.all([
      updateMessageEvent("ws_1", streamId, messageId, (p) => ({
        ...p,
        replyCount: 3,
        threadSummary: { lastReplyContentMarkdown: "hi", participantIds: ["u1"] },
      })),
      updateMessageEvent("ws_1", streamId, messageId, (p) => ({
        ...p,
        threadId: "thread_123",
      })),
    ])

    const event = await db.events.get(["ws_1", "evt_race"])
    const payload = event?.payload as Record<string, unknown>
    expect(payload.threadId).toBe("thread_123")
    expect(payload.replyCount).toBe(3)
    expect(payload.threadSummary).toEqual({ lastReplyContentMarkdown: "hi", participantIds: ["u1"] })
  })
})

describe("updateMessageEvent — indexed payload.messageId lookup", () => {
  function seedRow(overrides: {
    id: string
    streamId: string
    sequence: string
    payload: Record<string, unknown>
    eventType?: StreamEvent["eventType"]
  }): CachedEvent {
    return {
      ...makeEvent({
        id: overrides.id,
        streamId: overrides.streamId,
        sequence: overrides.sequence,
        payload: overrides.payload,
        eventType: overrides.eventType ?? "message_created",
      }),
      workspaceId: "ws_1",
      _sequenceNum: Number(overrides.sequence),
      _cachedAt: Date.now(),
    } as CachedEvent
  }

  beforeEach(async () => {
    await db.events.clear()
  })

  it("the same message id in two streams patches only the caller's stream", async () => {
    const messageId = "msg_moved"
    await db.events.bulkPut([
      seedRow({ id: "evt_old_stream", streamId: "stream_old", sequence: "1", payload: { messageId, tag: "old" } }),
      seedRow({ id: "evt_new_stream", streamId: "stream_new", sequence: "1", payload: { messageId, tag: "new" } }),
    ])

    await updateMessageEvent("ws_1", "stream_new", messageId, (p) => ({ ...p, tag: "patched" }))

    const rows = await db.events.bulkGet([
      ["ws_1", "evt_old_stream"],
      ["ws_1", "evt_new_stream"],
    ])
    expect(rows.map((row) => (row?.payload as Record<string, unknown>).tag)).toEqual(["old", "patched"])
  })
})

describe("optimisticReplyCountUpdate", () => {
  const streamId = "stream_optimistic"

  function seedAnchor(id: string, payload: Record<string, unknown>) {
    return db.events.put({
      ...makeEvent({ id, streamId, sequence: "1", payload }),
      workspaceId: "ws_1",
      _sequenceNum: 1,
      _cachedAt: Date.now(),
    } as CachedEvent)
  }

  const summary: ThreadSummary = {
    lastReplyAt: "2026-08-11T10:00:00.000Z",
    participants: [{ id: "user_me", type: "user" }],
    latestReply: { messageId: "msg_mine", actorId: "user_me", actorType: "user", contentMarkdown: "my reply" },
  }

  beforeEach(async () => {
    await db.events.clear()
  })

  it("appends the sender to an existing summary's participants and replaces latestReply", async () => {
    const existing: ThreadSummary = {
      lastReplyAt: "2026-08-11T09:00:00.000Z",
      participants: [{ id: "user_other", type: "user" }],
      latestReply: {
        messageId: "msg_theirs",
        actorId: "user_other",
        actorType: "user",
        contentMarkdown: "their reply",
      },
    }
    await seedAnchor("evt_merge", { messageId: "msg_anchor", replyCount: 1, threadSummary: existing })

    await optimisticReplyCountUpdate("ws_1", streamId, "msg_anchor", "draft_panel", summary)

    const row = await db.events.get(["ws_1", "evt_merge"])
    expect(row?.payload).toEqual({
      messageId: "msg_anchor",
      threadId: "draft_panel",
      replyCount: 2,
      threadSummary: {
        lastReplyAt: summary.lastReplyAt,
        participants: [{ id: "user_other", type: "user" }, ...summary.participants],
        latestReply: summary.latestReply,
      },
    })
  })

  it("keeps an already-present sender once, and never grows participants past the server's cap of 3", async () => {
    const alreadyIn: ThreadSummary["participants"] = [
      { id: "user_a", type: "user" },
      { id: "user_me", type: "user" },
    ]
    const full: ThreadSummary["participants"] = [
      { id: "user_a", type: "user" },
      { id: "persona_b", type: "persona" },
      { id: "bot_c", type: "bot" },
    ]
    const latestReply = { messageId: "msg_a", actorId: "user_a", actorType: "user" as const, contentMarkdown: "a" }
    await seedAnchor("evt_dedupe", {
      messageId: "msg_dedupe",
      replyCount: 4,
      threadSummary: { lastReplyAt: "2026-08-11T09:00:00.000Z", participants: alreadyIn, latestReply },
    })
    await seedAnchor("evt_capped", {
      messageId: "msg_capped",
      replyCount: 9,
      threadSummary: { lastReplyAt: "2026-08-11T09:00:00.000Z", participants: full, latestReply },
    })

    await optimisticReplyCountUpdate("ws_1", streamId, "msg_dedupe", "draft_panel", summary)
    await optimisticReplyCountUpdate("ws_1", streamId, "msg_capped", "draft_panel", summary)

    const rows = await db.events.bulkGet([
      ["ws_1", "evt_dedupe"],
      ["ws_1", "evt_capped"],
    ])
    expect(rows.map((row) => (row?.payload as { threadSummary: ThreadSummary }).threadSummary.participants)).toEqual([
      alreadyIn,
      full,
    ])
  })
})

// ---------------------------------------------------------------------------
// Read-side filtering (the logic inside useEvents useMemo)
// ---------------------------------------------------------------------------

describe("registerStreamSocketHandlers — bot_runtime:presence cache patching", () => {
  // Active Pi runtimes touch presence on every poll/step (multiple times per
  // second). The bootstrap cache must not be patched when only `lastSeenAt`
  // advanced, or every active session bursts cascade re-renders through
  // StreamContent and the composer subtree — that's what was making mobile
  // typing feel laggy.

  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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
    }
  }

  function seedBootstrap(
    queryClient: QueryClient,
    streamId: string,
    presence: Record<string, BotRuntimePresenceSummary | null>
  ): CachedStreamBootstrap {
    const base = makeBootstrap([], streamId)
    const cached: CachedStreamBootstrap = {
      ...base,
      botRuntimePresence: presence,
      windowVersion: 0,
      windowFloor: "0",
    }
    queryClient.setQueryData(streamKeys.bootstrap("ws_1", streamId), cached)
    return cached
  }

  function makePresence(overrides: Partial<BotRuntimePresenceSummary> = {}): BotRuntimePresenceSummary {
    return {
      botId: "bot_1",
      runtimeKind: "pi-local",
      instanceId: "inst_1",
      displayName: "Pi-on-laptop",
      status: "busy",
      acceptingInvocations: false,
      statusText: "Searching the workspace…",
      lastSeenAt: new Date(1700000000000).toISOString(),
      ...overrides,
    }
  }

  it("does not patch the bootstrap cache when only lastSeenAt advances", () => {
    const queryClient = new QueryClient()
    const streamId = "stream_presence_skip"
    const initial = seedBootstrap(queryClient, streamId, { bot_1: makePresence() })
    const before = queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap("ws_1", streamId))

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    emit("bot_runtime:presence", {
      workspaceId: "ws_1",
      streamId,
      botId: "bot_1",
      presence: makePresence({ lastSeenAt: new Date(1700000001000).toISOString() }),
    })

    // Same reference both ways — the cache value must stay identical so
    // downstream `useStreamBootstrap` consumers don't re-render.
    const after = queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap("ws_1", streamId))
    expect(after).toBe(before)
    expect(after).toBe(initial)

    cleanup()
  })

  it("patches the cache when statusText changes", () => {
    const queryClient = new QueryClient()
    const streamId = "stream_presence_text"
    seedBootstrap(queryClient, streamId, { bot_1: makePresence({ statusText: "Searching the workspace…" }) })
    const before = queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap("ws_1", streamId))

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    emit("bot_runtime:presence", {
      workspaceId: "ws_1",
      streamId,
      botId: "bot_1",
      presence: makePresence({
        statusText: "Composing reply…",
        lastSeenAt: new Date(1700000001000).toISOString(),
      }),
    })

    const after = queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap("ws_1", streamId))
    expect(after).not.toBe(before)
    expect(after?.botRuntimePresence?.bot_1?.statusText).toBe("Composing reply…")

    cleanup()
  })

  // The stream's command set is computed server-side at bootstrap time, so a
  // runtime liveness edge (coming online / going away / instance swap) must
  // refetch it — otherwise a scratchpad opened before its agent connected keeps
  // an empty slash menu until the next full bootstrap. Available↔busy flips
  // happen on every turn and must NOT refetch.
  describe("command-set refresh on liveness edges", () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

    it("refetches and patches commands when a runtime comes online", async () => {
      const queryClient = new QueryClient()
      const streamId = "stream_cmd_online"
      seedBootstrap(queryClient, streamId, { bot_1: null })
      const compact = { name: "compact", description: "Compact the linked session" }
      const listForStream = vi.spyOn(commandsApi, "listForStream").mockResolvedValue([compact])

      const { socket, emit } = createTestSocket()
      const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

      emit("bot_runtime:presence", {
        workspaceId: "ws_1",
        streamId,
        botId: "bot_1",
        presence: makePresence({ status: "available", acceptingInvocations: true }),
      })
      await flush()

      expect(listForStream).toHaveBeenCalledWith("ws_1", streamId)
      const after = queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap("ws_1", streamId))
      expect(after?.commands).toEqual([compact])

      listForStream.mockRestore()
      cleanup()
    })

    it("does not refetch on an available↔busy flip of the same instance", async () => {
      const queryClient = new QueryClient()
      const streamId = "stream_cmd_busy"
      seedBootstrap(queryClient, streamId, { bot_1: makePresence({ status: "available" }) })
      const listForStream = vi.spyOn(commandsApi, "listForStream").mockResolvedValue([])

      const { socket, emit } = createTestSocket()
      const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

      emit("bot_runtime:presence", {
        workspaceId: "ws_1",
        streamId,
        botId: "bot_1",
        presence: makePresence({ status: "busy", statusText: "Working in Claude Code…" }),
      })
      await flush()

      expect(listForStream).not.toHaveBeenCalled()

      listForStream.mockRestore()
      cleanup()
    })
  })
})

describe("registerStreamSocketHandlers — E2E send reconciliation seeds the decrypt cache", () => {
  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.pendingMessages.clear()
    await db.pendingOperations.clear()
    clearDecryptCache()
  })

  it("seeds the server event id with the optimistic plaintext so it renders decrypted on arrival", async () => {
    const streamId = "stream_e2e_echo"
    const plaintextJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "secret" }] }] }

    // Optimistic (self-sent) event holds the plaintext we just encrypted.
    await db.events.put({
      id: "temp_1",
      workspaceId: "ws_1",
      streamId,
      sequence: "999",
      _sequenceNum: 999,
      eventType: "message_created",
      payload: { messageId: "temp_1", contentMarkdown: "secret", contentJson: plaintextJson },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _status: "pending",
      _cachedAt: Date.now(),
    })
    await db.pendingMessages.add({
      clientId: "temp_1",
      workspaceId: "ws_1",
      streamId,
      content: "secret",
      contentFormat: "markdown",
      createdAt: Date.now(),
      retryCount: 0,
    })

    const { socket, emit } = createTestSocket()
    const queryClient = new QueryClient()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    // Server echoes the message back as ciphertext + envelope, with clientMessageId.
    await emit("message:created", {
      workspaceId: "ws_1",
      streamId,
      event: {
        id: "evt_server",
        streamId,
        sequence: "1000",
        eventType: "message_created",
        payload: {
          messageId: "evt_server",
          clientMessageId: "temp_1",
          contentMarkdown: "🔒 Encrypted",
          contentJson: null,
          ciphertext: "base64ciphertext",
          envelope: { v: 2 },
        },
        actorId: "user_1",
        actorType: "user",
        createdAt: new Date().toISOString(),
      },
    })

    // Optimistic row swapped for the server row, and the decrypt cache is
    // pre-seeded so the encrypted server event never flashes "decrypting".
    expect(await db.events.get(["ws_1", "temp_1"])).toBeUndefined()
    expect(await db.events.get(["ws_1", "evt_server"])).toBeDefined()
    expect(getCachedDecryption("evt_server")).toMatchObject({
      status: "decrypted",
      value: { contentMarkdown: "secret", contentJson: plaintextJson },
    })

    cleanup()
  })

  it("removes a failed command sidecar when the live server event confirms the command", async () => {
    const streamId = "stream_command_echo"
    const optimistic = {
      id: "temp_command_echo",
      workspaceId: "ws_1",
      streamId,
      sequence: "999",
      _sequenceNum: 999,
      eventType: "command_dispatched" as const,
      payload: { commandId: "temp_command_echo", name: "stop", args: "", status: "dispatched" },
      actorId: "user_1",
      actorType: "user" as const,
      createdAt: new Date().toISOString(),
      _status: "failed" as const,
      _cachedAt: Date.now(),
    }
    await db.events.bulkPut([
      optimistic,
      {
        ...optimistic,
        id: "temp_command_echo:failed",
        eventType: "command_failed",
        payload: { commandId: "temp_command_echo", error: "Timed out" },
      },
    ])

    const { socket, emit } = createTestSocket()
    const queryClient = new QueryClient()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    await emit("command:dispatched", {
      workspaceId: "ws_1",
      streamId,
      event: {
        id: "evt_command_echo",
        streamId,
        sequence: "1000",
        eventType: "command_dispatched",
        payload: {
          commandId: "cmd_echo",
          clientCommandId: "temp_command_echo",
          name: "stop",
          args: "",
          status: "dispatched",
        },
        actorId: "user_1",
        actorType: "user",
        createdAt: new Date().toISOString(),
      },
    })

    expect(
      await db.events.bulkGet([
        ["ws_1", "temp_command_echo"],
        ["ws_1", "temp_command_echo:failed"],
      ])
    ).toEqual([undefined, undefined])
    expect(await db.events.get(["ws_1", "evt_command_echo"])).toBeDefined()

    cleanup()
  })
})

// ---------------------------------------------------------------------------
// Board reply: the swap carries the optimistic conversationId onto the real event
// ---------------------------------------------------------------------------

describe("registerStreamSocketHandlers — board reply conversationId carry-forward", () => {
  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  beforeEach(async () => {
    await db.events.clear()
    await db.pendingMessages.clear()
  })

  it("carries the optimistic event's conversationId onto the real event so the board card doesn't blink the reply out", async () => {
    const streamId = "stream_board_reply"

    // The optimistic board reply tags its event with the target conversation.
    await db.events.put({
      id: "temp_reply",
      workspaceId: "ws_1",
      streamId,
      sequence: "1700000000000",
      _sequenceNum: 1700000000000,
      eventType: "message_created",
      payload: {
        messageId: "temp_reply",
        contentMarkdown: "my reply",
        contentJson: { type: "doc", content: [] },
        conversationId: "conv_42",
      },
      actorId: "user_1",
      actorType: "user",
      createdAt: new Date().toISOString(),
      _status: "pending",
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())

    // The server echo carries clientMessageId but NOT conversationId (that rides a
    // separate conversation:updated). The swap must carry it forward.
    await emit("message:created", {
      workspaceId: "ws_1",
      streamId,
      event: {
        id: "msg_real",
        streamId,
        sequence: "5",
        eventType: "message_created",
        payload: {
          messageId: "msg_real",
          clientMessageId: "temp_reply",
          contentMarkdown: "my reply",
          contentJson: { type: "doc", content: [] },
        },
        actorId: "user_1",
        actorType: "user",
        createdAt: new Date().toISOString(),
      },
    })

    expect(await db.events.get(["ws_1", "temp_reply"])).toBeUndefined()
    const real = await db.events.get(["ws_1", "msg_real"])
    expect((real?.payload as { conversationId?: string }).conversationId).toBe("conv_42")

    cleanup()
  })
})

// ---------------------------------------------------------------------------
// Sequence gap detection — live events that skip past the cached tail
// ---------------------------------------------------------------------------

describe("registerStreamSocketHandlers — sequence gap detection (INV-53)", () => {
  // A live event whose sequence leaves a hole behind the latest persisted one
  // means events were missed (zombie socket, server bounce, failed catch-up).
  // The handler must report the pre-write latest sequence so the caller can
  // fetch the hole — without it the gap is permanent until a full reload.

  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  function makeWireEvent(id: string, streamId: string, sequence: string): StreamEvent {
    return {
      id,
      streamId,
      sequence,
      eventType: "message_created",
      payload: { messageId: id, contentMarkdown: "hi", contentJson: { type: "doc", content: [] } },
      actorId: "user_2",
      actorType: "user",
      createdAt: new Date().toISOString(),
    }
  }

  async function seedPersisted(streamId: string, id: string, sequence: number): Promise<void> {
    await db.events.put({
      ...makeEvent({ id, streamId, sequence: String(sequence) }),
      workspaceId: "ws_1",
      _sequenceNum: sequence,
      _cachedAt: Date.now(),
    })
  }

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.pendingMessages.clear()
  })

  it("reports a gap when a live message skips past the latest persisted event", async () => {
    const streamId = "stream_gap"
    await seedPersisted(streamId, "evt_100", 100)
    const onSequenceGap = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient(), { onSequenceGap })

    await emit("message:created", { workspaceId: "ws_1", streamId, event: makeWireEvent("evt_102", streamId, "102") })

    expect(onSequenceGap).toHaveBeenCalledWith({ streamId, afterSequence: "100" })
    // The gap-revealing event itself is still written.
    expect(await db.events.get(["ws_1", "evt_102"])).toBeDefined()
    cleanup()
  })

  it("does not report a gap for the contiguous next event", async () => {
    const streamId = "stream_contiguous"
    await seedPersisted(streamId, "evt_100", 100)
    const onSequenceGap = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient(), { onSequenceGap })

    await emit("message:created", { workspaceId: "ws_1", streamId, event: makeWireEvent("evt_101", streamId, "101") })

    expect(onSequenceGap).not.toHaveBeenCalled()
    cleanup()
  })

  it("detects gaps on append-style events (membership, sessions) too", async () => {
    const streamId = "stream_gap_member"
    await seedPersisted(streamId, "evt_100", 100)
    const onSequenceGap = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient(), { onSequenceGap })

    await emit("stream:member_joined", {
      workspaceId: "ws_1",
      streamId,
      event: { ...makeWireEvent("evt_103", streamId, "103"), eventType: "member_joined", payload: {} },
    })

    expect(onSequenceGap).toHaveBeenCalledWith({ streamId, afterSequence: "100" })
    expect(await db.events.get(["ws_1", "evt_103"])).toBeDefined()
    cleanup()
  })

  // -------------------------------------------------------------------------
  // Broadcast-chain detection (INV-61) — exact, no command-event phantoms
  // -------------------------------------------------------------------------

  async function seedStamped(streamId: string, id: string, sequence: number, broadcastSequence: string | null) {
    await db.events.put({
      ...makeEvent({ id, streamId, sequence: String(sequence) }),
      broadcastSequence,
      workspaceId: "ws_1",
      _sequenceNum: sequence,
      _cachedAt: Date.now(),
    })
  }

  it("does not report a gap when skipped global slots belong to viewer-invisible events (INV-61)", async () => {
    const streamId = "stream_bcast_clean"
    // Persisted tail: message at global 100, broadcast 50. Another user's
    // command events consumed global 101-102 but were never delivered here.
    await seedStamped(streamId, "evt_100", 100, "50")
    const onSequenceGap = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient(), { onSequenceGap })

    await emit("message:created", {
      workspaceId: "ws_1",
      streamId,
      event: { ...makeWireEvent("evt_103", streamId, "103"), broadcastSequence: "51" },
    })

    // The pre-INV-61 global heuristic would have flagged this as a gap and
    // fired a futile backfill; the dense broadcast chain proves it's contiguous.
    expect(onSequenceGap).not.toHaveBeenCalled()
    cleanup()
  })

  it("reports a broadcast-chain gap with the latest GLOBAL sequence as cursor", async () => {
    const streamId = "stream_bcast_gap"
    await seedStamped(streamId, "evt_100", 100, "50")
    // Own command event sits on the global tail without a broadcast slot —
    // the cursor must still be the global latest so `bootstrap?after=`
    // fetches everything missed.
    await seedStamped(streamId, "cmd_101", 101, null)
    const onSequenceGap = vi.fn()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient(), { onSequenceGap })

    await emit("message:created", {
      workspaceId: "ws_1",
      streamId,
      event: { ...makeWireEvent("evt_105", streamId, "105"), broadcastSequence: "52" },
    })

    expect(onSequenceGap).toHaveBeenCalledWith({ streamId, afterSequence: "101" })
    cleanup()
  })
})

describe("getPersistedTail", () => {
  beforeEach(async () => {
    await db.events.clear()
  })

  it("finds the highest broadcast stamp below an unstamped global tail", async () => {
    const streamId = "stream_tail_scan"
    await db.events.bulkPut([
      {
        ...makeEvent({ id: "evt_a", streamId, sequence: "100" }),
        broadcastSequence: "50",
        workspaceId: "ws_1",
        _sequenceNum: 100,
        _cachedAt: Date.now(),
      },
      {
        ...makeEvent({ id: "cmd_b", streamId, sequence: "101" }),
        broadcastSequence: null,
        workspaceId: "ws_1",
        _sequenceNum: 101,
        _cachedAt: Date.now(),
      },
    ])

    expect(await getPersistedTail("ws_1", streamId)).toEqual({ latestSequence: "101", latestBroadcastSequence: "50" })
  })

  it("excludes pending/failed optimistic rows from both cursors", async () => {
    const streamId = "stream_tail_pending"
    const placeholder = Date.now()
    await db.events.bulkPut([
      {
        ...makeEvent({ id: "evt_a", streamId, sequence: "100" }),
        broadcastSequence: "50",
        workspaceId: "ws_1",
        _sequenceNum: 100,
        _cachedAt: Date.now(),
      },
      {
        ...makeEvent({ id: "temp_x", streamId, sequence: String(placeholder) }),
        broadcastSequence: null,
        workspaceId: "ws_1",
        _sequenceNum: placeholder,
        _status: "pending",
        _cachedAt: Date.now(),
      },
    ])

    expect(await getPersistedTail("ws_1", streamId)).toEqual({ latestSequence: "100", latestBroadcastSequence: "50" })
  })
})

describe("bootstrap no-op rewrite skip (perceived-perf: silence spurious liveQuery emissions)", () => {
  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.pendingMessages.clear()
  })

  it("never skips a row carrying optimistic _status (the put intentionally clears it)", async () => {
    const streamId = "stream_status"
    const event = makeEvent({ id: "evt_1", streamId, sequence: "100" })
    await db.events.put({
      ...event,
      workspaceId: "ws_1",
      _sequenceNum: 100,
      _cachedAt: Date.now(),
      _status: "sent",
    })

    await applyStreamBootstrap("ws_1", streamId, makeBootstrap([event], streamId))

    const row = await db.events.get(["ws_1", "evt_1"])
    expect(row?._status).toBeUndefined()
  })
})

describe("preserveBakedInAppData", () => {
  const inAppData: LinkPreviewSummary["inAppData"] = {
    kind: "message",
    accessTier: "full",
    authorName: "Author",
    contentPreview: "hi",
  }

  function preview(overrides: Partial<LinkPreviewSummary> & { id: string }): LinkPreviewSummary {
    return {
      url: `https://app.threa.io/p/${overrides.id}`,
      title: null,
      description: null,
      imageUrl: null,
      faviconUrl: null,
      siteName: null,
      contentType: "message_link",
      position: 0,
      ...overrides,
    }
  }

  it("carries baked inAppData forward by id when the broadcast lacks it", () => {
    const existing = [preview({ id: "lp_1", inAppData })]
    const incoming = [preview({ id: "lp_1" })]

    const merged = preserveBakedInAppData(incoming, existing)

    expect(merged[0].inAppData).toEqual(inAppData)
  })

  it("does not carry to a re-extracted preview with a fresh id", () => {
    const existing = [preview({ id: "lp_old", inAppData })]
    const incoming = [preview({ id: "lp_new" })]

    const merged = preserveBakedInAppData(incoming, existing)

    expect(merged[0].inAppData).toBeUndefined()
  })
})

describe("registerStreamSocketHandlers — read-state counter wiring", () => {
  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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
    }
  }

  beforeEach(async () => {
    await Promise.all([db.unreadState.clear(), db.events.clear()])
  })

  it("drops the deleted message's held activity rows on message_deleted (fix A2)", async () => {
    const streamId = "stream_del"
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: {},
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [
        {
          id: "act_del",
          workspaceId: "ws_1",
          userId: "usr_1",
          activityType: "mention",
          streamId,
          messageId: "msg_del",
          actorId: "usr_2",
          actorType: "user",
          context: {},
          readAt: null,
          createdAt: new Date().toISOString(),
          isSelf: false,
          emoji: null,
        },
        {
          id: "act_keep",
          workspaceId: "ws_1",
          userId: "usr_1",
          activityType: "mention",
          streamId,
          messageId: "msg_keep",
          actorId: "usr_2",
          actorType: "user",
          context: {},
          readAt: null,
          createdAt: new Date().toISOString(),
          isSelf: false,
          emoji: null,
        },
      ],
      latestOrdinals: {},
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })

    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    emit("message:deleted", {
      workspaceId: "ws_1",
      streamId,
      messageId: "msg_del",
      deletedAt: new Date().toISOString(),
    })

    await vi.waitFor(async () => {
      const state = await db.unreadState.get("ws_1")
      expect(state?.unreadActivities?.map((a) => a.id)).toEqual(["act_keep"])
    })

    cleanup()
  })
})

describe("registerStreamSocketHandlers — thread:updated patch (anchor-agnostic)", () => {
  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  const summary = {
    lastReplyAt: new Date().toISOString(),
    participants: [{ id: "user_2", type: "user" as const }],
    latestReply: { messageId: "msg_r1", actorId: "user_2", actorType: "user" as const, contentMarkdown: "a reply" },
  }

  beforeEach(async () => {
    await db.events.clear()
  })

  it("heals a card anchor (event_) live, located by event id", async () => {
    const streamId = "stream_tu_card"
    // A threadable card row (e.g. delegation:created) — anchored by its own id.
    await db.events.put({
      ...makeEvent({ id: "event_card1", streamId, sequence: "12", eventType: "delegation:created" }),
      payload: { delegationId: "dlg_1", title: "Do the thing" },
      workspaceId: "ws_1",
      _sequenceNum: 12,
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())

    await emit("thread:updated", {
      workspaceId: "ws_1",
      streamId,
      parentStreamId: streamId,
      anchorId: "event_card1",
      threadId: "stream_thread_c",
      replyCount: 2,
      threadSummary: summary,
    })

    const row = await db.events.get(["ws_1", "event_card1"])
    expect(row?.payload).toMatchObject({
      delegationId: "dlg_1",
      threadId: "stream_thread_c",
      replyCount: 2,
      threadSummary: summary,
    })
    cleanup()
  })

  it("thread:updated writes the parent card's reply stats (absolute count, last-write-wins)", async () => {
    const streamId = "stream_tu_double"
    await db.events.put({
      ...makeEvent({ id: "evt_double_parent", streamId, sequence: "10" }),
      payload: { messageId: "msg_double", contentMarkdown: "parent" },
      workspaceId: "ws_1",
      _sequenceNum: 10,
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient())

    // The patch carries an ABSOLUTE count — re-delivery is idempotent (last-write-wins).
    await emit("thread:updated", {
      workspaceId: "ws_1",
      streamId,
      parentStreamId: streamId,
      anchorId: "msg_double",
      threadId: "stream_thread_d",
      replyCount: 4,
      threadSummary: summary,
    })
    await emit("thread:updated", {
      workspaceId: "ws_1",
      streamId,
      parentStreamId: streamId,
      anchorId: "msg_double",
      threadId: "stream_thread_d",
      replyCount: 4,
      threadSummary: summary,
    })

    const row = await db.events.get(["ws_1", "evt_double_parent"])
    expect(row?.payload).toMatchObject({ replyCount: 4, threadId: "stream_thread_d", threadSummary: summary })
    cleanup()
  })
})

describe("applyStreamBootstrap — threadStates healing (append mode)", () => {
  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.pendingMessages.clear()
  })

  const healSummary = {
    lastReplyAt: new Date().toISOString(),
    participants: [{ id: "user_2", type: "user" as const }],
    latestReply: { messageId: "msg_r9", actorId: "user_2", actorType: "user" as const, contentMarkdown: "latest" },
  }

  it("heals a stale parent row behind the append cursor from threadStates", async () => {
    const streamId = "stream_heal"

    // Parent row persisted long ago; every live thread patch for it was missed.
    await db.events.put({
      ...makeEvent({ id: "evt_stale_parent", streamId, sequence: "10" }),
      payload: { messageId: "msg_stale_parent", contentMarkdown: "parent" },
      workspaceId: "ws_1",
      _sequenceNum: 10,
      _cachedAt: Date.now() - 60_000,
    })

    // Append response: only a newer unrelated event, plus the threadStates map.
    const bootstrap: StreamBootstrap = {
      ...makeBootstrap([makeEvent({ id: "evt_new", streamId, sequence: "20" })], streamId),
      syncMode: "append",
      snapshotAt: new Date().toISOString(),
      threadStates: [
        {
          anchorId: "msg_stale_parent",
          threadId: "stream_thread_1",
          replyCount: 6,
          threadSummary: healSummary,
        },
      ],
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    const row = await db.events.get(["ws_1", "evt_stale_parent"])
    expect(row?.payload).toMatchObject({
      messageId: "msg_stale_parent",
      threadId: "stream_thread_1",
      replyCount: 6,
      threadSummary: healSummary,
    })
    // Bootstrap data, not a socket patch — the freshness watermark stays unset.
    expect(row?._patchedAt).toBeUndefined()
  })

  it("preserves a parent row patched by a socket handler after the snapshot", async () => {
    const streamId = "stream_heal_fresh"
    const snapshotAt = new Date(Date.now() - 5_000).toISOString()

    // Socket patch landed AFTER the bootstrap snapshot — it is fresher.
    await db.events.put({
      ...makeEvent({ id: "evt_fresh_parent", streamId, sequence: "10" }),
      payload: { messageId: "msg_fresh_parent", contentMarkdown: "parent", threadId: "stream_thread_2", replyCount: 7 },
      workspaceId: "ws_1",
      _sequenceNum: 10,
      _cachedAt: Date.now(),
      _patchedAt: Date.now(),
    })

    const bootstrap: StreamBootstrap = {
      ...makeBootstrap([], streamId),
      syncMode: "append",
      snapshotAt,
      threadStates: [
        {
          anchorId: "msg_fresh_parent",
          threadId: "stream_thread_2",
          replyCount: 6,
          threadSummary: null,
        },
      ],
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    const row = await db.events.get(["ws_1", "evt_fresh_parent"])
    expect(row?.payload).toMatchObject({ replyCount: 7, threadId: "stream_thread_2" })
  })
})

describe("registerStreamSocketHandlers — shared-message slot ingestion (Amendment A)", () => {
  // Live events carry the slot carrier; handlers merge it into `db.slots` in the
  // same transaction as the event write. The bootstrap query cache is never
  // touched. The invalidate-refetch survives only as the deploy-skew fallback
  // for share-bearing events that arrive with NEITHER map.

  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  function okEntry(contentMarkdown: string, messageId = "msg_src"): SharedMessageSlot {
    return {
      type: "sharedMessage",
      state: "ok",
      messageId,
      streamId: "stream_src",
      authorId: "usr_9",
      authorType: "user",
      authorName: null,
      contentJson: { type: "doc", content: [] },
      contentMarkdown,
      editedAt: null,
      createdAt: "2026-04-23T10:00:00Z",
      attachments: [],
    }
  }

  const shareNodeContent = {
    type: "doc",
    content: [{ type: "sharedMessage", attrs: { messageId: "msg_src", streamId: "stream_src" } }],
  }

  async function readSlotMap(streamId: string): Promise<SlotMap> {
    const rows = await db.slots.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()
    const map: SlotMap = {}
    for (const row of rows) map[row.slotKey] = row.value
    return map
  }

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.pendingMessages.clear()
    await db.slots.clear()
  })

  it("message:created merges the canonical wire map into db.slots and skips invalidation", async () => {
    const streamId = "stream_wire_hydration"
    const queryClient = new QueryClient()
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    await emit("message:created", {
      workspaceId: "ws_1",
      streamId,
      event: makeEvent({
        id: "evt_share",
        streamId,
        sequence: "100",
        payload: { messageId: "msg_new", contentJson: shareNodeContent },
      }),
      slots: { [sharedMessageSlotKey("msg_src")]: okEntry("from the wire") },
    })

    expect(await readSlotMap(streamId)).toEqual({ [sharedMessageSlotKey("msg_src")]: okEntry("from the wire") })
    expect(invalidateQueries).not.toHaveBeenCalled()
    expect(queryClient.getQueryCache().find({ queryKey: streamKeys.bootstrap("ws_1", streamId) })).toBeUndefined()

    cleanup()
  })

  it("message:created rekeys a legacy-only payload (old server / sync_log) to canonical keys", async () => {
    const streamId = "stream_wire_legacy"
    const queryClient = new QueryClient()
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    await emit("message:created", {
      workspaceId: "ws_1",
      streamId,
      event: makeEvent({
        id: "evt_share_legacy",
        streamId,
        sequence: "100",
        payload: { messageId: "msg_new", contentJson: shareNodeContent },
      }),
      sharedMessages: { msg_src: okEntry("legacy wire") },
    })

    expect(await readSlotMap(streamId)).toEqual({ [sharedMessageSlotKey("msg_src")]: okEntry("legacy wire") })
    expect(invalidateQueries).not.toHaveBeenCalled()

    cleanup()
  })

  it("message:created falls back to invalidating when a share-bearing event carries no map (deploy skew)", async () => {
    const streamId = "stream_skew_created"
    const queryClient = new QueryClient()
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    await emit("message:created", {
      workspaceId: "ws_1",
      streamId,
      event: makeEvent({
        id: "evt_skew",
        streamId,
        sequence: "100",
        payload: { messageId: "msg_skew", contentJson: shareNodeContent },
      }),
    })

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: streamKeys.bootstrap("ws_1", streamId) })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: streamKeys.events("ws_1", streamId) })
    expect(await readSlotMap(streamId)).toEqual({})

    cleanup()
  })

  // The card renders from this array and never fetches, so a live edit that
  // swaps or drops a memo has to rewrite it here. Nothing else would: the stale
  // row survives the whole session otherwise.
  it("message:edited replaces the cached memo summaries, including with an empty set", async () => {
    const streamId = "stream_memo_edit"
    const queryClient = new QueryClient()
    const stale = {
      memoId: "memo_old",
      title: "Launch in May",
      knowledgeType: "decision" as const,
      memoType: "conversation" as const,
      tags: [],
      updatedAt: "2026-07-01T00:00:00.000Z",
    }
    const fresh = { ...stale, memoId: "memo_new", title: "Timezone change" }

    for (const [id, memoEmbeds] of [
      ["evt_swap", [fresh]],
      ["evt_clear", []],
    ] as const) {
      await db.events.put({
        ...makeEvent({
          id,
          streamId,
          sequence: "50",
          payload: { messageId: `msg_${id}`, contentMarkdown: "old", memoEmbeds: [stale] },
        }),
        workspaceId: "ws_1",
        _sequenceNum: 50,
        _cachedAt: Date.now(),
      })

      const { socket, emit } = createTestSocket()
      const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)
      await emit("message:edited", {
        workspaceId: "ws_1",
        streamId,
        event: makeEvent({
          id: `${id}_edit`,
          streamId,
          sequence: "101",
          eventType: "message_edited",
          payload: { messageId: `msg_${id}`, contentJson: {}, contentMarkdown: "edited", memoEmbeds },
        }),
      })
      cleanup()

      const row = await db.events.get(["ws_1", id])
      expect((row?.payload as { memoEmbeds: unknown }).memoEmbeds).toEqual(memoEmbeds)
    }
  })

  // An edit event can arrive AFTER a memo:updated patch it predates — the edit
  // resolved its summaries before the memo changed. Per memo, the strictly
  // newer updatedAt wins, so the card never repaints backwards; the edit still
  // decides WHICH memos have cards at all.
  it("message:edited does not repaint a summary backwards past a newer memo:updated patch", async () => {
    const streamId = "stream_memo_edit_race"
    const queryClient = new QueryClient()
    const base = {
      memoId: "memo_raced",
      knowledgeType: "decision" as const,
      memoType: "conversation" as const,
      tags: [],
    }
    const patched = { ...base, title: "Launch in June", updatedAt: "2026-07-31T12:00:00.000Z" }
    const preUpdate = { ...base, title: "Launch in May", updatedAt: "2026-07-31T11:00:00.000Z" }
    await db.events.put({
      ...makeEvent({
        id: "evt_raced",
        streamId,
        sequence: "50",
        payload: { messageId: "msg_raced", contentMarkdown: "old", memoEmbeds: [patched] },
      }),
      workspaceId: "ws_1",
      _sequenceNum: 50,
      _cachedAt: Date.now(),
    })

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)
    await emit("message:edited", {
      workspaceId: "ws_1",
      streamId,
      event: makeEvent({
        id: "evt_raced_edit",
        streamId,
        sequence: "101",
        eventType: "message_edited",
        payload: { messageId: "msg_raced", contentJson: {}, contentMarkdown: "edited", memoEmbeds: [preUpdate] },
      }),
    })
    cleanup()

    const row = await db.events.get(["ws_1", "evt_raced"])
    expect((row?.payload as { memoEmbeds: Array<{ title: string }> }).memoEmbeds).toEqual([patched])
  })

  it("pointer:invalidated merges the fresh entry over the stale one without invalidating", async () => {
    const streamId = "stream_pointer_patch"
    const queryClient = new QueryClient()
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")
    await db.slots.bulkPut([
      {
        workspaceId: "ws_1",
        streamId,
        slotKey: sharedMessageSlotKey("msg_src"),
        value: okEntry("stale content"),
        _cachedAt: Date.now(),
      },
      {
        workspaceId: "ws_1",
        streamId,
        slotKey: sharedMessageSlotKey("msg_other"),
        value: okEntry("untouched", "msg_other"),
        _cachedAt: Date.now(),
      },
    ])

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    await emit("pointer:invalidated", {
      workspaceId: "ws_1",
      targetStreamId: streamId,
      sourceMessageId: "msg_src",
      slots: { [sharedMessageSlotKey("msg_src")]: okEntry("fresh content") },
    })

    expect(await readSlotMap(streamId)).toEqual({
      [sharedMessageSlotKey("msg_src")]: okEntry("fresh content"),
      [sharedMessageSlotKey("msg_other")]: okEntry("untouched", "msg_other"),
    })
    expect(invalidateQueries).not.toHaveBeenCalled()

    cleanup()
  })

  it("messages:moved merges the destination carrier under the destination stream (B3)", async () => {
    const sourceStreamId = "stream_move_src"
    const destinationStreamId = "stream_move_dst"
    const queryClient = new QueryClient()
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")

    const { socket, emit } = createTestSocket()
    // The handler registered for the DESTINATION room applies the destination leg.
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", destinationStreamId, queryClient)

    await emit("messages:moved", {
      workspaceId: "ws_1",
      streamId: sourceStreamId,
      sourceStreamId,
      destinationStreamId,
      targetMessageId: "msg_target",
      movedMessageIds: ["msg_moved"],
      thread: {
        ...makeBootstrap([], destinationStreamId).stream,
        type: "thread",
        parentStreamId: sourceStreamId,
        parentAnchorId: "msg_target",
        rootStreamId: sourceStreamId,
      },
      events: [
        makeEvent({
          id: "evt_moved",
          streamId: destinationStreamId,
          sequence: "10",
          payload: { messageId: "msg_moved", contentJson: shareNodeContent },
        }),
      ],
      removedEventIds: ["evt_moved"],
      sourceTombstoneEvent: makeEvent({
        id: "evt_tombstone",
        streamId: sourceStreamId,
        sequence: "99",
        eventType: "messages:moved",
        payload: {},
      }),
      parentReplyCount: 1,
      parentThreadSummary: null,
      slots: { [sharedMessageSlotKey("msg_src")]: okEntry("moved hydration") },
    })

    expect(await readSlotMap(destinationStreamId)).toEqual({
      [sharedMessageSlotKey("msg_src")]: okEntry("moved hydration"),
    })
    // The source leg carries no carrier — nothing lands under the source stream.
    expect(await readSlotMap(sourceStreamId)).toEqual({})
    expect(invalidateQueries).not.toHaveBeenCalled()

    cleanup()
  })
})

describe("applyStreamBootstrap — slot store ingestion (Amendment A)", () => {
  function okSlot(messageId: string, contentMarkdown: string): SharedMessageSlot {
    return {
      type: "sharedMessage",
      state: "ok",
      messageId,
      streamId: "stream_src",
      authorId: "usr_9",
      authorType: "user",
      authorName: null,
      contentJson: { type: "doc", content: [] },
      contentMarkdown,
      editedAt: null,
      createdAt: "2026-04-23T10:00:00Z",
      attachments: [],
    }
  }

  async function readSlotMap(streamId: string): Promise<SlotMap> {
    const rows = await db.slots.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()
    const map: SlotMap = {}
    for (const row of rows) map[row.slotKey] = row.value
    return map
  }

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.slots.clear()
  })

  it("replace mode refreshes in-window keys and preserves out-of-window page merges (B2)", async () => {
    const streamId = "stream_bootstrap_replace"
    await db.slots.bulkPut([
      {
        workspaceId: "ws_1",
        streamId,
        slotKey: sharedMessageSlotKey("msg_fresh"),
        value: okSlot("msg_fresh", "stale snapshot"),
        _cachedAt: 1,
      },
      // Merged by an older page whose events sit OUTSIDE the bootstrap window.
      {
        workspaceId: "ws_1",
        streamId,
        slotKey: sharedMessageSlotKey("msg_page"),
        value: okSlot("msg_page", "older page"),
        _cachedAt: 1,
      },
    ])

    const bootstrap: StreamBootstrap = {
      ...makeBootstrap(
        [
          makeEvent({
            id: "evt_1",
            streamId,
            sequence: "10",
            payload: {
              messageId: "msg_1",
              contentJson: {
                type: "doc",
                content: [{ type: "sharedMessage", attrs: { messageId: "msg_fresh", streamId: "stream_src" } }],
              },
            },
          }),
        ],
        streamId
      ),
      syncMode: "replace",
      slots: { [sharedMessageSlotKey("msg_fresh")]: okSlot("msg_fresh", "fresh") },
    }
    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect(await readSlotMap(streamId)).toEqual({
      [sharedMessageSlotKey("msg_fresh")]: okSlot("msg_fresh", "fresh"),
      [sharedMessageSlotKey("msg_page")]: okSlot("msg_page", "older page"),
    })
  })

  it("append mode merges incoming keys and retains keys the response omits", async () => {
    const streamId = "stream_bootstrap_append"
    await db.slots.put({
      workspaceId: "ws_1",
      streamId,
      slotKey: sharedMessageSlotKey("msg_existing"),
      value: okSlot("msg_existing", "existing"),
      _cachedAt: 1,
    })

    const bootstrap: StreamBootstrap = {
      ...makeBootstrap([], streamId),
      syncMode: "append",
      slots: { [sharedMessageSlotKey("msg_new")]: okSlot("msg_new", "new") },
    }
    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect(await readSlotMap(streamId)).toEqual({
      [sharedMessageSlotKey("msg_existing")]: okSlot("msg_existing", "existing"),
      [sharedMessageSlotKey("msg_new")]: okSlot("msg_new", "new"),
    })
  })
})

describe("applyStreamBootstrap standalone frontier persistence (non-member unlock)", () => {
  const streamId = "stream_frontier"

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.streamReadState.clear()
    await db.pendingMessages.clear()
  })

  it("seeds a never-read sentinel for a confirmed non-member absence — they have no membership mirror to fall back to", async () => {
    const bootstrap: StreamBootstrap = { ...makeBootstrap([], streamId), readState: null }

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect(await db.streamReadState.get(`ws_1:${streamId}`)).toMatchObject({
      streamId,
      lastReadEventId: null,
      lastReadSequence: null,
      lastReadAt: null,
    })
  })

  it("a confirmed absence does not clobber an existing frontier row", async () => {
    await db.streamReadState.put({
      id: `ws_1:${streamId}`,
      workspaceId: "ws_1",
      streamId,
      lastReadEventId: "evt_9",
      lastReadSequence: "42",
      lastReadAt: "2026-07-24T00:00:00.000Z",
      _cachedAt: Date.now(),
    })

    // A snapshot with no row (null) must not wipe a fresher locally-written row.
    await applyStreamBootstrap("ws_1", streamId, { ...makeBootstrap([], streamId), readState: null })

    expect(await db.streamReadState.get(`ws_1:${streamId}`)).toMatchObject({ lastReadEventId: "evt_9" })
  })

  it("never overwrites an explicit unread-to-zero row with a snapshot frontier that may predate the unread", async () => {
    await db.streamReadState.put({
      id: `ws_1:${streamId}`,
      workspaceId: "ws_1",
      streamId,
      lastReadEventId: null,
      lastReadSequence: null,
      lastReadAt: "2026-07-24T12:00:00.000Z",
      _cachedAt: Date.now(),
    })
    const bootstrap: StreamBootstrap = {
      ...makeBootstrap([], streamId),
      readState: { lastReadEventId: "evt_9", lastReadSequence: "42", lastReadAt: "2026-07-24T00:00:00.000Z" },
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect(await db.streamReadState.get(`ws_1:${streamId}`)).toMatchObject({ lastReadEventId: null })
  })

  it("max-merges the incoming row over the stored sequence — a stale snapshot never regresses the frontier", async () => {
    await db.streamReadState.put({
      id: `ws_1:${streamId}`,
      workspaceId: "ws_1",
      streamId,
      lastReadEventId: "evt_high",
      lastReadSequence: "90",
      lastReadAt: "2026-07-24T00:00:00.000Z",
      _cachedAt: Date.now(),
    })

    await applyStreamBootstrap("ws_1", streamId, {
      ...makeBootstrap([], streamId),
      readState: { lastReadEventId: "evt_low", lastReadSequence: "42", lastReadAt: "2026-07-24T00:00:00.000Z" },
    })
    expect(await db.streamReadState.get(`ws_1:${streamId}`)).toMatchObject({ lastReadEventId: "evt_high" })

    await applyStreamBootstrap("ws_1", streamId, {
      ...makeBootstrap([], streamId),
      readState: { lastReadEventId: "evt_higher", lastReadSequence: "100", lastReadAt: "2026-07-24T01:00:00.000Z" },
    })
    expect(await db.streamReadState.get(`ws_1:${streamId}`)).toMatchObject({ lastReadEventId: "evt_higher" })
  })
})

describe("registerStreamSocketHandlers — stream context rows", () => {
  const STREAM_ID = "stream_ctx"
  const THREAD_ID = "stream_ctx_thread"

  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => unknown>>()
    const socket = {
      on(event: string, handler: (payload: unknown) => unknown) {
        const set = handlers.get(event) ?? new Set()
        set.add(handler)
        handlers.set(event, set)
        return this
      },
      off(event: string, handler: (payload: unknown) => unknown) {
        handlers.get(event)?.delete(handler)
        return this
      },
    } as unknown as Socket

    return {
      socket,
      async emit(event: string, payload: unknown) {
        await Promise.all([...(handlers.get(event) ?? [])].map((handler) => handler(payload)))
      },
    }
  }

  function messageEvent(
    messageId: string,
    body: { href?: string; attachments?: AttachmentSummary[] },
    sequence = "10"
  ): StreamEvent {
    return {
      id: `event_${messageId}`,
      streamId: STREAM_ID,
      sequence,
      eventType: "message_created",
      payload: {
        messageId,
        contentMarkdown: "hello",
        contentJson: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: body.href
                ? [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: body.href } }] }]
                : [{ type: "text", text: "x" }],
            },
          ],
        },
        attachments: body.attachments ?? [],
      },
      actorId: "usr_1",
      actorType: "user",
      createdAt: "2026-07-01T10:00:00.000Z",
    }
  }

  let harness: ReturnType<typeof createTestSocket>
  let unregister: () => void

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.streamContextItems.clear()
    await db.streams.put({
      id: STREAM_ID,
      workspaceId: "ws_1",
      type: "channel",
      displayName: "ctx",
      slug: "ctx",
      description: null,
      visibility: "public",
      parentStreamId: null,
      rootStreamId: null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "usr_1",
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      archivedAt: null,
      _cachedAt: Date.now(),
    } as never)
    harness = createTestSocket()
    unregister = registerStreamSocketHandlers(harness.socket, "ws_1", STREAM_ID, new QueryClient())
  })

  afterEach(() => unregister())

  it("writes a pending row per artifact when a message lands", async () => {
    await harness.emit("message:created", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      event: messageEvent("msg_1", {
        href: "https://example.com/a",
        attachments: [{ id: "att_1", filename: "p.png", mimeType: "image/png", sizeBytes: 5 }],
      }),
    })

    const rows = await db.streamContextItems.toArray()
    expect(rows.map((r) => [r.key, r.streamId, r.rootStreamId, r._status]).sort()).toEqual([
      ["link:https://example.com/a:msg_1", STREAM_ID, STREAM_ID, "pending"],
      ["media:att_1:msg_1", STREAM_ID, STREAM_ID, "pending"],
    ])
    expect(rows.every((r) => r.occurredAt === "2026-07-01T10:00:00.000Z")).toBe(true)
  })

  it("files a thread's rows under its root so the tree feed sees them", async () => {
    await db.streams.put({
      id: THREAD_ID,
      workspaceId: "ws_1",
      type: "thread",
      displayName: null,
      slug: null,
      description: null,
      visibility: "private",
      parentStreamId: STREAM_ID,
      rootStreamId: STREAM_ID,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "usr_1",
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      archivedAt: null,
      _cachedAt: Date.now(),
    } as never)
    const threadHarness = createTestSocket()
    const off = registerStreamSocketHandlers(threadHarness.socket, "ws_1", THREAD_ID, new QueryClient())

    await threadHarness.emit("message:created", {
      workspaceId: "ws_1",
      streamId: THREAD_ID,
      event: { ...messageEvent("msg_t", { href: "https://example.com/t" }), streamId: THREAD_ID },
    })
    off()

    expect(await db.streamContextItems.get(["ws_1", "link:https://example.com/t:msg_t"])).toMatchObject({
      streamId: THREAD_ID,
      rootStreamId: STREAM_ID,
    })
  })

  it("rebuilds a message's rows on edit, dropping a link the edit removed", async () => {
    await harness.emit("message:created", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      event: messageEvent("msg_1", {
        href: "https://example.com/gone",
        attachments: [{ id: "att_1", filename: "p.png", mimeType: "image/png", sizeBytes: 5 }],
      }),
    })

    await harness.emit("message:edited", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      event: {
        id: "event_edit",
        streamId: STREAM_ID,
        sequence: "11",
        eventType: "message_edited",
        payload: {
          messageId: "msg_1",
          contentMarkdown: "hello",
          contentJson: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "x", marks: [{ type: "link", attrs: { href: "https://example.com/new" } }] },
                ],
              },
            ],
          },
        },
        actorId: "usr_1",
        actorType: "user",
        createdAt: "2026-07-01T11:00:00.000Z",
      },
    })

    const keys = (await db.streamContextItems.toArray()).map((r) => r.key).sort()
    // The attachment row survives (the edit payload doesn't carry attachments);
    // the removed link is gone and the new one is there.
    expect(keys).toEqual(["link:https://example.com/new:msg_1", "media:att_1:msg_1"])
  })

  it("writes memo rows from a memos:captured broadcast, anchored on the source message", async () => {
    await harness.emit("message:created", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      event: { ...messageEvent("msg_9", {}, "5"), createdAt: "2026-07-01T09:00:00.000Z" },
    })

    await harness.emit("stream:memos_captured", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      event: {
        id: "event_memos",
        streamId: STREAM_ID,
        sequence: "20",
        eventType: "memos:captured",
        payload: {
          memos: [{ memoId: "memo_1", title: "Decision", knowledgeType: "decision", sourceMessageIds: ["msg_9"] }],
        },
        actorId: null,
        actorType: null,
        createdAt: "2026-07-01T13:00:00.000Z",
      },
    })

    // Anchored on the source message's own time, not the debounced capture time.
    expect(await db.streamContextItems.get(["ws_1", "memo:memo_1:msg_9"])).toMatchObject({
      category: "memo",
      sourceMessageId: "msg_9",
      streamId: STREAM_ID,
      occurredAt: "2026-07-01T09:00:00.000Z",
    })
  })

  it("re-homes moved messages' rows onto the destination thread", async () => {
    await harness.emit("message:created", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      event: messageEvent("msg_1", { href: "https://example.com/a" }),
    })

    const thread = {
      id: THREAD_ID,
      workspaceId: "ws_1",
      type: "thread",
      displayName: null,
      slug: null,
      description: null,
      visibility: "private",
      parentStreamId: STREAM_ID,
      rootStreamId: STREAM_ID,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "usr_1",
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      archivedAt: null,
    } as unknown as Stream

    // Emitted on the SOURCE stream's handler only: the destination is a
    // brand-new thread with no subscription at move time, so the destination leg
    // does not exist in the real fan-out.
    await harness.emit("messages:moved", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      sourceStreamId: STREAM_ID,
      destinationStreamId: THREAD_ID,
      targetMessageId: "msg_target",
      movedMessageIds: ["msg_1"],
      thread,
      events: [],
      removedEventIds: [],
      sourceTombstoneEvent: {
        id: "event_tomb",
        streamId: STREAM_ID,
        sequence: "30",
        eventType: "messages_moved",
        payload: {},
        actorId: "usr_1",
        actorType: "user",
        createdAt: "2026-07-01T14:00:00.000Z",
      },
      parentReplyCount: 1,
      parentThreadSummary: null,
    })

    expect(await db.streamContextItems.get(["ws_1", "link:https://example.com/a:msg_1"])).toMatchObject({
      streamId: THREAD_ID,
      rootStreamId: STREAM_ID,
    })
  })
})

describe("registerStreamSocketHandlers — one handler set per (event source, stream)", () => {
  function createCountingSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
    const on = vi.fn((event: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(event) ?? new Set()
      set.add(handler)
      handlers.set(event, set)
    })
    const off = vi.fn((event: string, handler: (payload: unknown) => void) => {
      handlers.get(event)?.delete(handler)
    })
    const socket = {
      on(event: string, handler: (payload: unknown) => void) {
        on(event, handler)
        return this
      },
      off(event: string, handler: (payload: unknown) => void) {
        off(event, handler)
        return this
      },
    } as unknown as Socket
    return {
      socket,
      on,
      off,
      async emit(event: string, payload: unknown) {
        await Promise.all(Array.from(handlers.get(event) ?? []).map((handler) => handler(payload)))
      },
    }
  }

  function messageCreated(streamId: string, id: string, sequence: string, extraPayload: Record<string, unknown> = {}) {
    return {
      workspaceId: "ws_1",
      streamId,
      event: {
        id,
        streamId,
        sequence,
        eventType: "message_created",
        payload: {
          messageId: id,
          contentMarkdown: "hello https://example.com/x",
          contentJson: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "hello https://example.com/x" }],
              },
            ],
          },
          ...extraPayload,
        },
        actorId: "user_1",
        actorType: "user",
        createdAt: new Date().toISOString(),
      },
    }
  }

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.streamContextItems.clear()
    await db.pendingMessages.clear()
    clearDecryptCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("two registrations against one event source bind the listener set once", async () => {
    const streamId = "stream_shared_once"
    await db.streams.put({
      id: streamId,
      workspaceId: "ws_1",
      rootStreamId: streamId,
      _cachedAt: Date.now(),
    } as never)

    const { socket, emit } = createCountingSocket()
    // One scope read per apply — two bindings would read twice.
    const scopeReads = vi.spyOn(db.streams, "get")
    const queryClient = new QueryClient()

    const releaseA = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)
    const releaseB = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    await emit("message:created", messageCreated(streamId, "evt_shared", "10"))

    expect({
      scopeReads: scopeReads.mock.calls.length,
      persisted: (await db.events.get(["ws_1", "evt_shared"]))?.sequence,
    }).toEqual({ scopeReads: 1, persisted: "10" })

    releaseA()
    releaseB()
  })

  it("the listeners survive until the last release", async () => {
    const streamId = "stream_last_release"
    const { socket, emit } = createCountingSocket()
    const queryClient = new QueryClient()

    const releaseA = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)
    const releaseB = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    releaseA()
    await emit("message:created", messageCreated(streamId, "evt_after_first_release", "10"))
    expect(await db.events.get(["ws_1", "evt_after_first_release"])).toBeDefined()

    releaseB()
    await emit("message:created", messageCreated(streamId, "evt_after_last_release", "11"))
    expect(await db.events.get(["ws_1", "evt_after_last_release"])).toBeUndefined()
  })

  it("a second registrant with mismatched wiring throws", () => {
    const streamId = "stream_mismatch"
    const { socket } = createCountingSocket()
    const queryClient = new QueryClient()

    const release = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient, {
      onSequenceGap: () => {},
    })

    expect(() =>
      registerStreamSocketHandlers(socket, "ws_1", streamId, new QueryClient(), {
        onSequenceGap: () => {},
      })
    ).toThrow(/queryClient/)

    release()
  })

  it("every registrant's gap callback fires, and a released one stops", async () => {
    const streamId = "stream_gap_fanout"
    const { socket, emit } = createCountingSocket()
    const queryClient = new QueryClient()
    const gapsA: unknown[] = []
    const gapsB: unknown[] = []

    const releaseA = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient, {
      onSequenceGap: (gap) => gapsA.push(gap),
    })
    const releaseB = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient, {
      onSequenceGap: (gap) => gapsB.push(gap),
    })

    await emit("message:created", messageCreated(streamId, "evt_gap_base", "10"))
    await emit("message:created", messageCreated(streamId, "evt_gap_jump", "20"))

    expect({ gapsA, gapsB }).toEqual({
      gapsA: [{ streamId, afterSequence: "10" }],
      gapsB: [{ streamId, afterSequence: "10" }],
    })

    releaseA()
    await emit("message:created", messageCreated(streamId, "evt_gap_jump_again", "40"))

    expect({ gapsA, gapsB }).toEqual({
      gapsA: [{ streamId, afterSequence: "10" }],
      gapsB: [
        { streamId, afterSequence: "10" },
        { streamId, afterSequence: "20" },
      ],
    })

    releaseB()
  })
})

describe("registerStreamSocketHandlers — stream:activity is the single preview writer", () => {
  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  const contentJson = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "live" }] }],
  }

  function messageCreated(streamId: string, id: string, sequence: string, payload: Record<string, unknown> = {}) {
    return {
      workspaceId: "ws_1",
      streamId,
      event: {
        id,
        streamId,
        sequence,
        eventType: "message_created",
        payload: { messageId: id, contentMarkdown: "live", contentJson, ...payload },
        actorId: "user_7",
        actorType: "user",
        createdAt: "2026-08-04T10:00:00.000Z",
      },
    }
  }

  const bootstrapPreview = {
    authorId: "user_1",
    authorType: "user" as const,
    content: "from the bootstrap",
    createdAt: "2026-08-04T09:00:00.000Z",
  }

  async function seedStream(streamId: string) {
    await db.streams.put({
      id: streamId,
      workspaceId: "ws_1",
      rootStreamId: streamId,
      lastMessagePreview: bootstrapPreview,
      _cachedAt: Date.now(),
    } as never)
  }

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
    await db.streamContextItems.clear()
    await db.pendingMessages.clear()
    await db.slots.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("a live message writes no preview and no bootstrap cache entry", async () => {
    const streamId = "stream_single_writer"
    await seedStream(streamId)

    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      streams: [{ id: streamId, lastMessagePreview: bootstrapPreview }],
    } as unknown as WorkspaceBootstrap)
    const bootstrapBefore = queryClient.getQueryData(workspaceKeys.bootstrap("ws_1"))

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", streamId, queryClient)

    await emit("message:created", messageCreated(streamId, "evt_single", "10"))

    expect({
      persisted: (await db.events.get(["ws_1", "evt_single"]))?.sequence,
      preview: (await db.streams.get(["ws_1", streamId]))?.lastMessagePreview,
      bootstrapUnchanged: queryClient.getQueryData(workspaceKeys.bootstrap("ws_1")) === bootstrapBefore,
    }).toEqual({ persisted: "10", preview: bootstrapPreview, bootstrapUnchanged: true })

    cleanup()
  })
})

describe("registerStreamSocketHandlers — stream:created never treats an aside as the anchor's thread", () => {
  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  beforeEach(async () => {
    await db.events.clear()
    await db.streams.clear()
  })

  it("writes no threadId for an aside anchored on a message, while a thread still claims it", async () => {
    const hostId = "stream_host_aside_gate"
    await db.events.put({
      ...makeEvent({ id: "evt_anchor", streamId: hostId, sequence: "1", payload: { messageId: "msg_anchor" } }),
      workspaceId: "ws_1",
      _sequenceNum: 1,
      _cachedAt: Date.now(),
    })
    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", hostId, queryClient)
    const anchored = (id: string, type: "aside" | "thread"): Stream => ({
      id,
      workspaceId: "ws_1",
      type,
      displayName: null,
      slug: null,
      description: null,
      visibility: "private",
      parentStreamId: hostId,
      parentAnchorId: "msg_anchor",
      rootStreamId: type === "thread" ? hostId : null,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: "2026-08-20T10:00:00.000Z",
      updatedAt: "2026-08-20T10:00:00.000Z",
      archivedAt: null,
    })

    await emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_aside_1",
      stream: anchored("stream_aside_1", "aside"),
    })
    expect((await db.events.get(["ws_1", "evt_anchor"]))?.payload).not.toHaveProperty("threadId")
    expect(await db.streams.get(["ws_1", "stream_aside_1"])).toBeUndefined()

    await emit("stream:created", {
      workspaceId: "ws_1",
      streamId: "stream_thread_1",
      stream: anchored("stream_thread_1", "thread"),
    })
    expect((await db.events.get(["ws_1", "evt_anchor"]))?.payload).toMatchObject({ threadId: "stream_thread_1" })

    cleanup()
  })

  it("should leave this workspace's anchor and stream rows untouched when stream:created or messages:moved arrives for another workspace", async () => {
    const hostId = "stream_host_copied"
    const anchor = {
      ...makeEvent({ id: "evt_anchor_copied", streamId: hostId, sequence: "1", payload: { messageId: "msg_anchor" } }),
      workspaceId: "ws_1",
      _sequenceNum: 1,
      _cachedAt: 1,
    }
    await db.events.put(anchor)
    const queryClient = new QueryClient()
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", hostId, queryClient)
    const foreignThread: Stream = {
      id: "stream_thread_copied",
      workspaceId: "ws_other",
      type: "thread",
      displayName: null,
      slug: null,
      description: null,
      visibility: "private",
      parentStreamId: hostId,
      parentAnchorId: "msg_anchor",
      rootStreamId: hostId,
      companionMode: "off",
      companionPersonaId: null,
      createdBy: "user_1",
      createdAt: "2026-08-20T10:00:00.000Z",
      updatedAt: "2026-08-20T10:00:00.000Z",
      archivedAt: null,
    }

    await emit("stream:created", { workspaceId: "ws_other", streamId: foreignThread.id, stream: foreignThread })
    await emit("messages:moved", {
      workspaceId: "ws_other",
      streamId: hostId,
      sourceStreamId: hostId,
      destinationStreamId: foreignThread.id,
      targetMessageId: "msg_anchor",
      movedMessageIds: ["msg_anchor"],
      thread: foreignThread,
      events: [],
      removedEventIds: [anchor.id],
      sourceTombstoneEvent: {
        id: "event_tomb_copied",
        streamId: hostId,
        sequence: "2",
        eventType: "messages_moved",
        payload: {},
        actorId: "user_1",
        actorType: "user",
        createdAt: "2026-08-20T10:00:00.000Z",
      },
      parentReplyCount: 1,
      parentThreadSummary: null,
    })

    expect({ events: await db.events.toArray(), streams: await db.streams.toArray() }).toEqual({
      events: [anchor],
      streams: [],
    })

    cleanup()
  })
})

describe("registerStreamSocketHandlers — workspace isolation", () => {
  const STREAM_ID = "stream_copied"
  const NOW = 1_700_000_000_000
  const CREATED_AT = "2026-08-20T10:00:00.000Z"

  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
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

  function cachedMessage(workspaceId: string, contentMarkdown: string, payload: Record<string, unknown> = {}) {
    return {
      ...makeEvent({ id: "evt_copied", streamId: STREAM_ID, sequence: "7", createdAt: CREATED_AT }),
      payload: { messageId: "msg_copied", contentMarkdown, ...payload },
      workspaceId,
      _sequenceNum: 7,
      _cachedAt: 1,
    } satisfies CachedEvent
  }

  function sharedSlot(workspaceId: string, contentMarkdown: string) {
    const value: SharedMessageSlot = {
      type: "sharedMessage",
      state: "ok",
      messageId: "msg_src",
      streamId: "stream_src",
      authorId: "usr_9",
      authorType: "user",
      authorName: null,
      contentJson: { type: "doc", content: [] },
      contentMarkdown,
      editedAt: null,
      createdAt: CREATED_AT,
      attachments: [],
    }
    return {
      workspaceId,
      streamId: STREAM_ID,
      slotKey: sharedMessageSlotKey("msg_src"),
      value,
      _cachedAt: 1,
    }
  }

  function cachedMessageAt(
    workspaceId: string,
    contentMarkdown: string,
    sequence: number,
    overrides: Partial<CachedEvent> = {}
  ): CachedEvent {
    return {
      ...cachedMessage(workspaceId, contentMarkdown),
      sequence: String(sequence),
      _sequenceNum: sequence,
      ...overrides,
    }
  }

  function optimisticCopy(workspaceId: string, id: string, anchor: number | undefined): CachedEvent {
    return {
      id,
      workspaceId,
      streamId: STREAM_ID,
      sequence: "999",
      _sequenceNum: 999,
      eventType: "message_created",
      payload: { messageId: id, contentMarkdown: "sending" },
      actorId: "usr_1",
      actorType: "user",
      createdAt: CREATED_AT,
      _status: "pending",
      ...(anchor === undefined ? {} : { _anchorSequenceNum: anchor }),
      _cachedAt: 1,
    }
  }

  beforeEach(async () => {
    await db.events.clear()
    await db.slots.clear()
    await db.streams.clear()
    await db.pendingMessages.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should patch only this workspace's copy when reaction:added arrives and another workspace holds the same message id", async () => {
    const rowA = cachedMessage("ws_a", "from a")
    const rowB = cachedMessage("ws_b", "from b", { reactions: { "🔥": ["usr_b"] } })
    await db.events.bulkPut([rowA, rowB])
    vi.spyOn(Date, "now").mockReturnValue(NOW)

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_a", STREAM_ID, new QueryClient())
    await emit("reaction:added", {
      workspaceId: "ws_a",
      streamId: STREAM_ID,
      messageId: "msg_copied",
      emoji: "👍",
      userId: "usr_a",
    })
    cleanup()

    expect(await db.events.toArray()).toEqual([
      { ...rowA, payload: { ...rowA.payload, reactions: { "👍": ["usr_a"] } }, _cachedAt: NOW, _patchedAt: NOW },
      rowB,
    ])
  })

  it("should leave this workspace's rows untouched when message:created arrives for another workspace", async () => {
    const optimistic: CachedEvent = {
      id: "temp_echo",
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      sequence: "999",
      _sequenceNum: 999,
      eventType: "message_created",
      payload: { messageId: "temp_echo", contentMarkdown: "sending" },
      actorId: "usr_1",
      actorType: "user",
      createdAt: CREATED_AT,
      _status: "pending",
      _cachedAt: 1,
    }
    const pending = {
      clientId: "temp_echo",
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      content: "sending",
      contentFormat: "markdown" as const,
      createdAt: 1,
      retryCount: 0,
    }
    const slot = sharedSlot("ws_1", "stale content")
    await db.events.put(optimistic)
    await db.pendingMessages.add(pending)
    await db.slots.put(slot)

    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", STREAM_ID, new QueryClient())
    await emit("message:created", {
      workspaceId: "ws_other",
      streamId: STREAM_ID,
      event: makeEvent({
        id: "evt_foreign",
        streamId: STREAM_ID,
        sequence: "10",
        createdAt: CREATED_AT,
        payload: {
          messageId: "msg_foreign",
          clientMessageId: "temp_echo",
          contentMarkdown: "from the other workspace",
          contentJson: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "from the other workspace" }] }],
          },
        },
      }),
      slots: { [sharedMessageSlotKey("msg_src")]: sharedSlot("ws_other", "fresh content").value },
    })
    cleanup()

    expect({
      events: await db.events.toArray(),
      pendingMessages: await db.pendingMessages.toArray(),
      slots: await db.slots.toArray(),
    }).toEqual({ events: [optimistic], pendingMessages: [pending], slots: [slot] })
  })

  it("should leave another workspace's rows untouched when this workspace applies a replace bootstrap over the same stream id", async () => {
    const rowsB = [
      cachedMessageAt("ws_b", "from b", 17, {
        payload: { messageId: "msg_copied", contentMarkdown: "from b", reactions: { "🔥": ["usr_b"] } },
      }),
      { ...cachedMessageAt("ws_b", "stale b", 30), id: "evt_stale" },
      { ...optimisticCopy("ws_b", "temp_copy", 17), _sentAt: 5 },
      optimisticCopy("ws_b", "temp_unanchored", undefined),
    ]
    await db.events.bulkPut([
      cachedMessageAt("ws_a", "from a", 7),
      { ...cachedMessageAt("ws_a", "stale a", 8), id: "evt_stale" },
      optimisticCopy("ws_a", "temp_copy", 7),
      ...rowsB,
    ])
    vi.spyOn(Date, "now").mockReturnValue(NOW)
    const refreshed = makeEvent({
      id: "evt_copied",
      streamId: STREAM_ID,
      sequence: "7",
      createdAt: CREATED_AT,
      payload: { messageId: "msg_copied", contentMarkdown: "fresh a" },
    })
    const tail = makeEvent({ id: "evt_tail", streamId: STREAM_ID, sequence: "20", createdAt: CREATED_AT })
    const bootstrap = makeBootstrap([refreshed, tail], STREAM_ID)

    await applyStreamBootstrap("ws_a", STREAM_ID, {
      ...bootstrap,
      stream: { ...bootstrap.stream, workspaceId: "ws_a" },
    })

    const rows = await db.events.toArray()
    expect({
      ws_a: rows.filter((row) => row.workspaceId === "ws_a"),
      ws_b: rows.filter((row) => row.workspaceId === "ws_b"),
    }).toEqual({
      ws_a: [
        { ...refreshed, workspaceId: "ws_a", _sequenceNum: 7, _cachedAt: NOW },
        { ...tail, workspaceId: "ws_a", _sequenceNum: 20, _cachedAt: NOW },
      ],
      ws_b: rowsB,
    })
  })
})

describe("toCachedStreamBootstrap — window floor", () => {
  it("should keep windowFloor at 0 when an append page lands on a window that opened empty", () => {
    const streamId = "stream_floor"
    const opened = toCachedStreamBootstrap(makeBootstrap([], streamId))
    const appendPage: StreamBootstrap = {
      ...makeBootstrap(
        [makeEvent({ id: "evt_50", streamId, sequence: "50" }), makeEvent({ id: "evt_60", streamId, sequence: "60" })],
        streamId
      ),
      syncMode: "append",
    }

    expect({ opened: opened.windowFloor, appended: toCachedStreamBootstrap(appendPage, opened).windowFloor }).toEqual({
      opened: "0",
      appended: "0",
    })
  })
})

describe("applyStreamBootstrap — guarded merges", () => {
  beforeEach(async () => {
    await Promise.all([db.events.clear(), db.streams.clear(), db.streamReadState.clear(), db.unreadState.clear()])
  })

  it("should keep a socket event between the max bootstrap event and latestSequence when the bootstrap prunes its window", async () => {
    const streamId = "stream_ceiling"
    await db.events.put({
      ...makeEvent({ id: "evt_socket", streamId, sequence: "160" }),
      workspaceId: "ws_1",
      _sequenceNum: 160,
      _cachedAt: Date.now(),
    })
    const bootstrap = {
      ...makeBootstrap(
        [makeEvent({ id: "evt_A", streamId, sequence: "100" }), makeEvent({ id: "evt_B", streamId, sequence: "150" })],
        streamId
      ),
      latestSequence: "200",
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    const ids = (await db.events.where("[workspaceId+streamId]").equals(["ws_1", streamId]).toArray()).map((e) => e.id)
    expect(ids.sort()).toEqual(["evt_A", "evt_B", "evt_socket"])
  })

  it("should keep the cached stream row's lastMessagePreview when applyStreamBootstrap merges stream metadata", async () => {
    const streamId = "stream_preview_kept"
    const bootstrap = makeBootstrap([], streamId)
    const lastMessagePreview = {
      authorId: "user_2",
      authorType: "user" as const,
      content: "latest",
      createdAt: "2026-07-01T00:00:00.000Z",
    }
    await db.streams.put({ ...bootstrap.stream, lastMessagePreview, _cachedAt: Date.now() } as never)

    await applyStreamBootstrap("ws_1", streamId, bootstrap)

    expect((await db.streams.get(["ws_1", streamId]))?.lastMessagePreview).toEqual(lastMessagePreview)
  })

  it("should mirror a preserved local frontier into the workspace bootstrap cache when queryClient is given", async () => {
    const streamId = "stream_mirror"
    const fetchStartedAt = Date.now() - 5000
    const local = { lastReadEventId: "evt_50", lastReadSequence: "50", lastReadAt: "2026-01-01T00:00:05.000Z" }
    await db.streamReadState.put({
      id: `ws_1:${streamId}`,
      workspaceId: "ws_1",
      streamId,
      ...local,
      _cachedAt: Date.now() - 1000,
    })
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      streamReadState: {
        [streamId]: { lastReadEventId: "evt_100", lastReadSequence: "100", lastReadAt: "2026-01-01T00:00:01.000Z" },
      },
    } as unknown as WorkspaceBootstrap)
    const bootstrap = {
      ...makeBootstrap([], streamId),
      readState: { lastReadEventId: "evt_100", lastReadSequence: "100", lastReadAt: "2026-01-01T00:00:01.000Z" },
    }

    await applyStreamBootstrap("ws_1", streamId, bootstrap, { fetchStartedAt, queryClient })

    expect(
      queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streamReadState?.[streamId]
    ).toMatchObject(local)
  })

  it("should leave unread counters untouched when applyStreamBootstrap runs without fetchStartedAt", async () => {
    const streamId = "stream_no_fetch_start"
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { [streamId]: 3 },
      mentionCounts: {},
      activityCounts: {},
      unreadActivityCount: 0,
      unreadActivities: [],
      latestOrdinals: { [streamId]: 5 },
      mutedStreamIds: [],
      counterTouchedAt: {},
      _cachedAt: Date.now(),
    })

    await applyStreamBootstrap("ws_1", streamId, { ...makeBootstrap([], streamId), unreadCount: 1, messageCount: 9 })

    const state = await db.unreadState.get("ws_1")
    expect({ unread: state?.unreadCounts[streamId], ordinal: state?.latestOrdinals?.[streamId] }).toEqual({
      unread: 3,
      ordinal: 5,
    })
  })
})

describe("registerStreamSocketHandlers — guarded live patches", () => {
  const STREAM_ID = "stream_guarded"

  function createTestSocket() {
    const handlers = new Map<string, Set<(payload: unknown) => unknown>>()
    const socket = {
      on(event: string, handler: (payload: unknown) => unknown) {
        const set = handlers.get(event) ?? new Set()
        set.add(handler)
        handlers.set(event, set)
        return this
      },
      off(event: string, handler: (payload: unknown) => unknown) {
        handlers.get(event)?.delete(handler)
        return this
      },
    } as unknown as Socket
    return {
      socket,
      async emit(event: string, payload: unknown) {
        await Promise.all([...(handlers.get(event) ?? [])].map((handler) => handler(payload)))
      },
    }
  }

  beforeEach(async () => {
    await Promise.all([db.events.clear(), db.streams.clear(), db.unreadState.clear()])
  })

  it("should keep replyCount when thread:updated arrives without replyCount", async () => {
    await db.events.put({
      ...makeEvent({ id: "evt_parent", streamId: STREAM_ID, sequence: "10" }),
      payload: { messageId: "msg_parent", contentMarkdown: "parent", replyCount: 4, threadId: "stream_thread" },
      workspaceId: "ws_1",
      _sequenceNum: 10,
      _cachedAt: Date.now(),
    })
    const summary = {
      lastReplyAt: "2026-07-01T00:00:00.000Z",
      participants: [{ id: "user_2", type: "user" as const }],
      latestReply: { messageId: "msg_r1", actorId: "user_2", actorType: "user" as const, contentMarkdown: "edited" },
    }
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", STREAM_ID, new QueryClient())

    await emit("thread:updated", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      parentStreamId: STREAM_ID,
      anchorId: "msg_parent",
      threadId: "stream_thread",
      threadSummary: summary,
    })

    expect((await db.events.get(["ws_1", "evt_parent"]))?.payload).toMatchObject({
      replyCount: 4,
      threadSummary: summary,
    })
    cleanup()
  })

  it("should drop the held activity row when reaction:removed lands", async () => {
    const reactionActivity = {
      id: "act_reaction",
      workspaceId: "ws_1",
      userId: "usr_1",
      activityType: "reaction",
      streamId: STREAM_ID,
      messageId: "msg_reacted",
      actorId: "usr_2",
      actorType: "user",
      context: {},
      readAt: null,
      createdAt: "2026-07-01T00:00:00.000Z",
      isSelf: false,
      emoji: ":fire:",
    }
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: {},
      mentionCounts: {},
      activityCounts: { [STREAM_ID]: 1 },
      unreadActivityCount: 1,
      unreadActivities: [reactionActivity as never],
      latestOrdinals: {},
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", STREAM_ID, new QueryClient())

    await emit("reaction:removed", {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      messageId: "msg_reacted",
      emoji: ":fire:",
      userId: "usr_2",
    })

    await vi.waitFor(async () => {
      expect((await db.unreadState.get("ws_1"))?.unreadActivities?.map((row) => row.id)).toEqual([])
    })
    cleanup()
  })

  function appendPayload(eventType: StreamEvent["eventType"]) {
    return {
      workspaceId: "ws_1",
      streamId: STREAM_ID,
      event: makeEvent({ id: `event_${eventType}`, streamId: STREAM_ID, sequence: "20", eventType, payload: {} }),
    }
  }

  const unsharedReference = {
    messageId: "msg_edited",
    streamId: STREAM_ID,
    sourceMessageId: "msg_source",
    flavor: "pointer",
  }

  it.each([
    {
      event: "memo:updated",
      payload: {
        workspaceId: "ws_1",
        streamId: STREAM_ID,
        memoId: "memo_1",
        summary: {
          memoId: "memo_1",
          title: "t",
          knowledgeType: "decision",
          memoType: "conversation",
          tags: [],
          updatedAt: "2026-07-01T00:00:00.000Z",
        },
      },
      queryKey: labelKeys.messages("ws_1", "label_1"),
    },
    {
      event: "message:edited",
      payload: {
        workspaceId: "ws_1",
        streamId: STREAM_ID,
        event: makeEvent({
          id: "event_edit",
          streamId: STREAM_ID,
          sequence: "21",
          eventType: "message_edited",
          payload: { messageId: "msg_edited", contentJson: {}, contentMarkdown: "edited" },
        }),
      },
      queryKey: unsharedReferenceKeys.list("ws_1"),
    },
    {
      event: "pointer:invalidated",
      payload: { workspaceId: "ws_1", targetStreamId: STREAM_ID, sourceMessageId: "msg_source" },
      queryKey: unsharedReferenceKeys.list("ws_1"),
    },
    {
      event: "stream:delegation_created",
      payload: appendPayload("delegation:created"),
      queryKey: delegationKeys.stream("ws_1", STREAM_ID),
    },
    {
      event: "stream:delegation_status_changed",
      payload: appendPayload("delegation:status_changed"),
      queryKey: agentOutcomeKeys.all,
    },
    {
      event: "stream:subagent_created",
      payload: appendPayload("subagent:created"),
      queryKey: subagentKeys.run("ws_1", "sub_1"),
    },
    {
      event: "stream:subagent_status_changed",
      payload: appendPayload("subagent:status_changed"),
      queryKey: agentOutcomeKeys.all,
    },
    {
      event: "stream:agent_follow_up_scheduled",
      payload: appendPayload("agent:follow_up_scheduled"),
      queryKey: agentOutcomeKeys.all,
    },
    {
      event: "stream:agent_follow_up_cancelled",
      payload: appendPayload("agent:follow_up_cancelled"),
      queryKey: agentOutcomeKeys.all,
    },
  ])("should invalidate $queryKey when $event lands", async ({ event, payload, queryKey }) => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(queryKey, { references: [unsharedReference] })
    const { socket, emit } = createTestSocket()
    const cleanup = registerStreamSocketHandlers(socket, "ws_1", STREAM_ID, queryClient)

    await emit(event, payload)

    await vi.waitFor(() => expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true))
    cleanup()
  })
})
