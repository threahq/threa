import { describe, it, expect, beforeEach, vi } from "vitest"
import { QueryClient } from "@tanstack/react-query"
import { db } from "@/db"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { streamKeys } from "@/hooks/use-streams"
import {
  applyReadStateSnapshotsIdb,
  commitReadAll,
  putReadStateIdbIfUntouchedSince,
  type ReadStateSnapshot,
} from "./read-state"
import { resetRowConfirmations } from "./bootstrap-diff"

function snapshot(overrides: Partial<ReadStateSnapshot> = {}): ReadStateSnapshot {
  return {
    streamId: "stream_1",
    readMessageIds: ["msg_5", "msg_7"],
    lastReadEventId: "evt_4",
    lastReadSequence: "40",
    lastReadOrdinal: 4,
    ...overrides,
  }
}

async function seedUnreadState() {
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
}

function makeActivity(id: string, messageId: string) {
  return {
    id,
    workspaceId: "ws_1",
    userId: "usr_1",
    activityType: "mention",
    streamId: "stream_1",
    messageId,
    actorId: "usr_2",
    actorType: "user" as const,
    context: {},
    isSelf: false,
    readAt: null,
    emoji: null,
    createdAt: new Date().toISOString(),
  }
}

async function seedMembership() {
  await db.streamMemberships.put({
    id: "ws_1:stream_1",
    workspaceId: "ws_1",
    streamId: "stream_1",
    memberId: "member_1",
    notificationLevel: null,
    joinedAt: new Date().toISOString(),
    _cachedAt: Date.now(),
  })
}

describe("putReadStateIdbIfUntouchedSince", () => {
  beforeEach(async () => {
    resetRowConfirmations()
    await db.streamReadState.clear()
  })

  it("rejects a response when a newer frontier already owns the stream", async () => {
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_newer",
      lastReadSequence: "3",
      lastReadAt: null,
      _cachedAt: 13,
    })

    await expect(
      putReadStateIdbIfUntouchedSince(
        "ws_1",
        "stream_1",
        { lastReadEventId: "evt_stale", lastReadSequence: "2", lastReadAt: null },
        11,
        14
      )
    ).resolves.toBe(false)
    expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
      lastReadEventId: "evt_newer",
      lastReadSequence: "3",
      _cachedAt: 13,
    })
  })
})

describe("applyReadStateSnapshotsIdb", () => {
  beforeEach(async () => {
    resetRowConfirmations()
    await Promise.all([
      db.unreadState.clear(),
      db.streamMemberships.clear(),
      db.streams.clear(),
      db.streamReadState.clear(),
    ])
  })

  it("drops held activity for exactly the marked messages (message-granular badge coupling)", async () => {
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 6 },
      mentionCounts: { stream_1: 2 },
      activityCounts: { stream_1: 2 },
      unreadActivityCount: 2,
      unreadActivities: [makeActivity("act_1", "msg_5"), makeActivity("act_2", "msg_9")],
      latestOrdinals: { stream_1: 10 },
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })
    await seedMembership()

    // msg_5 was marked read; msg_9 belongs to another topic and keeps its badge.
    await applyReadStateSnapshotsIdb("ws_1", [snapshot({ markedMessageIds: ["msg_5"] })])

    const state = await db.unreadState.get("ws_1")
    expect(state?.unreadActivities?.map((a) => a.id)).toEqual(["act_2"])
    expect(state?.unreadActivityCount).toBe(1)
  })

  it("SETs the overlay, recomputes unread by the invariant, and writes the frontier", async () => {
    await seedUnreadState()
    await seedMembership()

    await applyReadStateSnapshotsIdb("ws_1", [snapshot()])

    const state = await db.unreadState.get("ws_1")
    expect(state?.readMessageIds?.stream_1).toEqual(["msg_5", "msg_7"])
    expect(state?.unreadCounts.stream_1).toBe(4) // 10 - 4 - 2

    // The frontier lands in stream_read_state — including with no membership row:
    // upserting read state is always safe. Membership is never touched on a read.
    const readState = await db.streamReadState.get("ws_1:stream_1")
    expect(readState?.lastReadEventId).toBe("evt_4")
    expect(readState?.lastReadSequence).toBe("40")
  })
})

describe("applyReadStateSnapshotsIdb — startedAt freshness guard", () => {
  // A conversation read/unread response begun at T0 applies per stream only to
  // legs NOT touched at/after T0 (the request's own socket echo, or a later
  // action). A delayed earlier read-through-M5 must not regress a later
  // read-through-M10, and a delayed read must not erase a later explicit
  // unread — operation order (touched-at), not sequence max, decides.

  beforeEach(async () => {
    resetRowConfirmations()
    await Promise.all([
      db.unreadState.clear(),
      db.streamMemberships.clear(),
      db.streams.clear(),
      db.streamReadState.clear(),
    ])
  })

  it("skips a stream touched after departure — a delayed earlier read cannot regress a later one", async () => {
    await seedUnreadState()
    await seedMembership()

    // A later read-through-M10 landed AFTER the delayed request departed: its
    // echo/optimistic apply SET the overlay + frontier and stamped the touch.
    const touchedAt = Date.now()
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_10",
      lastReadSequence: "100",
      lastReadAt: "2026-01-01T00:00:10.000Z",
      _cachedAt: touchedAt,
    })
    const seeded = await db.unreadState.get("ws_1")
    await db.unreadState.put({
      ...seeded!,
      readMessageIds: { stream_1: ["m8", "m9", "m10"] },
      unreadCounts: { stream_1: 0 },
    })

    // The delayed earlier read-through-M5 response arrives.
    await applyReadStateSnapshotsIdb(
      "ws_1",
      [snapshot({ readMessageIds: ["m5"], lastReadEventId: "evt_5", lastReadSequence: "50", lastReadOrdinal: 5 })],
      touchedAt - 1000
    )

    // Frontier and overlay survive EXACTLY — no regression. Membership is
    // participation only and is never touched on a read.
    expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
      lastReadEventId: "evt_10",
      lastReadSequence: "100",
    })
    const state = await db.unreadState.get("ws_1")
    expect(state?.readMessageIds?.stream_1).toEqual(["m8", "m9", "m10"])
    expect(state?.unreadCounts.stream_1).toBe(0)
  })
})

describe("commitReadAll (atomic read-all application)", () => {
  beforeEach(async () => {
    await Promise.all([db.unreadState.clear(), db.streamReadState.clear()])
  })

  it("converges every surface to the canonical highest frontier (IDB 20 beats cache 10 and incoming 15)", async () => {
    await seedUnreadState()
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_20",
      lastReadSequence: "20",
      lastReadAt: null,
      _cachedAt: Date.now(),
    })
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      unreadCounts: { stream_1: 6 },
      streamReadState: { stream_1: { lastReadEventId: "evt_10", lastReadSequence: "10", lastReadAt: null } },
    })
    queryClient.setQueryData(streamKeys.bootstrap("ws_1", "stream_1"), {
      readState: { lastReadEventId: "evt_10", lastReadSequence: "10", lastReadAt: null },
    })

    await commitReadAll(
      queryClient,
      "ws_1",
      [{ streamId: "stream_1", lastReadOrdinal: 10 }],
      [
        {
          streamId: "stream_1",
          lastReadEventId: "evt_15",
          lastReadSequence: "15",
          lastReadOrdinal: 10,
          lastReadAt: null,
        },
      ]
    )

    // All three surfaces end at the canonical seq 20 — stale memory is lifted
    // to the persisted row instead of the incoming 15 writing over it.
    const readState = await db.streamReadState.get("ws_1:stream_1")
    expect(readState?.lastReadSequence).toBe("20")
    expect(readState?.lastReadEventId).toBe("evt_20")
    const bootstrap = queryClient.getQueryData<{
      unreadCounts: Record<string, number>
      streamReadState?: Record<string, { lastReadSequence: string | null }>
    }>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("20")
    const perStream = queryClient.getQueryData<{ readState?: { lastReadSequence: string | null } }>(
      streamKeys.bootstrap("ws_1", "stream_1")
    )
    expect(perStream?.readState?.lastReadSequence).toBe("20")
    // The counter clear rode the SAME transaction.
    expect((await db.unreadState.get("ws_1"))?.unreadCounts.stream_1).toBe(0)
    expect(bootstrap?.unreadCounts.stream_1).toBe(0)
  })

  it("rolls back the counter clear and publishes nothing when the frontier write fails (one transaction)", async () => {
    await seedUnreadState()
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      unreadCounts: { stream_1: 6 },
      streamReadState: {},
    })

    const putSpy = vi.spyOn(db.streamReadState, "bulkPut").mockRejectedValue(new Error("idb boom"))
    try {
      await expect(
        commitReadAll(
          queryClient,
          "ws_1",
          [{ streamId: "stream_1", lastReadOrdinal: 10 }],
          [
            {
              streamId: "stream_1",
              lastReadEventId: "evt_10",
              lastReadSequence: "100",
              lastReadOrdinal: 10,
              lastReadAt: null,
            },
          ]
        )
      ).rejects.toThrow("idb boom")
    } finally {
      putSpy.mockRestore()
    }

    // No partial IDB writes: the counter clear shared the aborted transaction.
    const state = await db.unreadState.get("ws_1")
    expect(state?.unreadCounts.stream_1).toBe(6)
    // And the caches never published the state the IDB lacks.
    const bootstrap = queryClient.getQueryData<{
      unreadCounts: Record<string, number>
      streamReadState?: Record<string, unknown>
    }>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadCounts.stream_1).toBe(6)
    expect(bootstrap?.streamReadState?.stream_1).toBeUndefined()
  })
})
