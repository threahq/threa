import { describe, it, expect } from "vitest"
import type { Activity } from "@threahq/types"
import {
  applyStreamActivityOrdinal,
  applyStreamReadOrdinal,
  applyStreamReadSet,
  applyStreamReadMessages,
  applyStreamsReadAllOrdinals,
  applyMovedSourceOrdinal,
  applyInboxHeld,
  deriveActivityCounts,
  upsertActivity,
  dropActivitiesById,
  dropMessageActivities,
  dropReactionActivity,
  reconcileActivities,
  rehomeActivities,
  diffCounterStreams,
  mergeBootstrapUnreadFields,
  pruneCounterTouches,
  type UnreadCounterState,
} from "./unread-counters"

function act(id: string, streamId: string | null, activityType = "message", extra: Partial<Activity> = {}): Activity {
  return {
    id,
    workspaceId: "ws_1",
    userId: "usr_1",
    activityType,
    streamId,
    messageId: `msg_${id}`,
    actorId: "usr_2",
    actorType: "user",
    context: {},
    readAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    isSelf: false,
    emoji: null,
    ...extra,
  }
}

function makeState(overrides: Partial<UnreadCounterState> = {}): UnreadCounterState {
  const merged: UnreadCounterState = {
    unreadCounts: {},
    unreadActivities: [],
    activityCounts: {},
    mentionCounts: {},
    unreadActivityCount: 0,
    latestOrdinals: {},
    ...overrides,
  }
  // The count fields are a derived projection — keep them consistent with the
  // held rows so a hand-built state is never internally contradictory.
  return { ...merged, ...deriveActivityCounts(merged.unreadActivities) }
}

describe("applyStreamActivityOrdinal", () => {
  // Bootstrap seeded: 5 messages total, 1 unread → implied read position 4.
  const seeded = makeState({ unreadCounts: { s1: 1 }, latestOrdinals: { s1: 5 } })

  it("sets unread from the ordinal delta for others' messages", () => {
    const next = applyStreamActivityOrdinal(seeded, "s1", 6, { isOwnMessage: false })
    expect(next.unreadCounts.s1).toBe(2)
    expect(next.latestOrdinals?.s1).toBe(6)
  })

  it("converges on out-of-order apply (sweep-rescued late sync ids)", () => {
    const inOrder = applyStreamActivityOrdinal(
      applyStreamActivityOrdinal(seeded, "s1", 6, { isOwnMessage: false }),
      "s1",
      7,
      { isOwnMessage: false }
    )
    const outOfOrder = applyStreamActivityOrdinal(
      applyStreamActivityOrdinal(seeded, "s1", 7, { isOwnMessage: false }),
      "s1",
      6,
      { isOwnMessage: false }
    )
    expect(outOfOrder).toEqual(inOrder)
    expect(outOfOrder.unreadCounts.s1).toBe(3)
  })

  it("advances the read position to the message for own sends (server auto-advance mirror)", () => {
    const next = applyStreamActivityOrdinal(seeded, "s1", 6, { isOwnMessage: true })
    expect(next.unreadCounts.s1).toBe(0)
    expect(next.latestOrdinals?.s1).toBe(6)
  })

  it("keeps newer messages unread when an own send applies out of order", () => {
    const other = applyStreamActivityOrdinal(seeded, "s1", 7, { isOwnMessage: false })
    const own = applyStreamActivityOrdinal(other, "s1", 6, { isOwnMessage: true })
    expect(own.unreadCounts.s1).toBe(1)
    expect(own.latestOrdinals?.s1).toBe(7)
  })

  it("seeds a baseline as the legacy increment when none exists", () => {
    const noBaseline = makeState({ unreadCounts: { s1: 2 }, latestOrdinals: undefined })
    const next = applyStreamActivityOrdinal(noBaseline, "s1", 9, { isOwnMessage: false })
    expect(next.unreadCounts.s1).toBe(3)
    expect(next.latestOrdinals?.s1).toBe(9)
    const again = applyStreamActivityOrdinal(next, "s1", 9, { isOwnMessage: false })
    expect(again.unreadCounts.s1).toBe(3)
  })

  it("sets the arrival timestamp on the first other-author message", () => {
    const next = applyStreamActivityOrdinal(seeded, "s1", 6, {
      isOwnMessage: false,
      createdAt: "2026-01-02T00:00:00.000Z",
    })
    expect(next.inboxArrivedAt).toEqual({ s1: "2026-01-02T00:00:00.000Z" })
  })
})

describe("applyStreamReadOrdinal", () => {
  // s1 has 2 unread mentions, s2 has 1 unread message; 3 unread messages on s1.
  const seeded = makeState({
    unreadCounts: { s1: 3 },
    unreadActivities: [act("a1", "s1", "mention"), act("a2", "s1", "mention"), act("a3", "s2")],
    latestOrdinals: { s1: 8 },
  })

  it("drops the stream's activity rows on read (coupling) and rederives the total", () => {
    const next = applyStreamReadOrdinal(seeded, "s1", 8)
    expect(next.unreadCounts.s1).toBe(0)
    expect(next.unreadActivities.map((a) => a.streamId)).toEqual(["s2"])
    expect(next.activityCounts.s1 ?? 0).toBe(0)
    expect(next.mentionCounts.s1 ?? 0).toBe(0)
    expect(next.activityCounts.s2).toBe(1)
    expect(next.unreadActivityCount).toBe(1) // s2's row survives
  })

  it("never regresses the read position on a stale read event", () => {
    const read = applyStreamReadOrdinal(seeded, "s1", 8)
    const stale = applyStreamReadOrdinal(read, "s1", 5)
    expect(stale.unreadCounts.s1).toBe(0)
  })

  it("does not drop held activity on a strictly stale read (below the current position)", () => {
    // Caught up at ordinal 8; a reaction then arrives. A stale read-to-3 (e.g.
    // out-of-order delivery) must not wipe activity that arrived after the real read.
    let state = makeState({ unreadCounts: { s1: 0 }, latestOrdinals: { s1: 8 } })
    state = upsertActivity(state, act("a1", "s1", "mention"))
    expect(state.unreadActivityCount).toBe(1)
    expect(applyStreamReadOrdinal(state, "s1", 3).unreadActivityCount).toBe(1)
    // A read at the current position (the D5 caught-up heal) still clears it.
    expect(applyStreamReadOrdinal(state, "s1", 8).unreadActivityCount).toBe(0)
  })

  it("sets held membership absolutely to true from the server's post-write inboxHeld", () => {
    const next = applyStreamReadOrdinal(seeded, "s1", 6, undefined, true)
    expect(next.inboxHeldStreamIds).toEqual(["s1"])
  })

  it("drops the recorded arrival once a read clears unread and leaves the stream unheld", () => {
    const arrived = { ...seeded, inboxArrivedAt: { s1: "2026-01-02T00:00:00.000Z" } }
    const next = applyStreamReadOrdinal(arrived, "s1", 8, undefined, false)
    expect(next.unreadCounts.s1).toBe(0)
    expect(next.inboxArrivedAt).toEqual({})
  })
})

describe("applyInboxHeld", () => {
  it("adds streams to the held set", () => {
    const state = makeState()
    const next = applyInboxHeld(state, ["s1", "s2"], true)
    expect(next.inboxHeldStreamIds).toEqual(expect.arrayContaining(["s1", "s2"]))
    expect(next.inboxHeldStreamIds).toHaveLength(2)
  })

  it("drops the recorded arrival when unheld while unread is zero", () => {
    const state = makeState({
      unreadCounts: { s1: 0 },
      inboxHeldStreamIds: ["s1"],
      inboxArrivedAt: { s1: "2026-01-02T00:00:00.000Z" },
    })
    const next = applyInboxHeld(state, ["s1"], false)
    expect(next.inboxArrivedAt).toEqual({})
  })
})

describe("applyStreamReadSet", () => {
  const seeded = makeState({
    unreadCounts: { s1: 0 },
    unreadActivities: [act("a1", "s2")],
    latestOrdinals: { s1: 8 },
  })

  it("moves the pointer BACKWARD and raises unread (the mark-unread case)", () => {
    const next = applyStreamReadSet(seeded, "s1", 5)
    expect(next.unreadCounts.s1).toBe(3)
  })

  it("should keep the stream held activity when applyStreamReadSet moves the pointer backward", () => {
    const mention = act("a_mention", "s1", "mention")
    const state = makeState({ unreadCounts: { s1: 0 }, unreadActivities: [mention], latestOrdinals: { s1: 8 } })

    const next = applyStreamReadSet(state, "s1", 5)

    expect({
      unreadActivities: next.unreadActivities,
      mentionCounts: next.mentionCounts,
      unreadCount: next.unreadCounts.s1,
    }).toEqual({ unreadActivities: [mention], mentionCounts: { s1: 1 }, unreadCount: 3 })
  })
})

describe("applyStreamsReadAllOrdinals", () => {
  it("applies each stream's read position and drops its activity (coupling)", () => {
    const state = makeState({
      unreadCounts: { s1: 2, s2: 5 },
      unreadActivities: [act("a1", "s1"), act("a2", "s2"), act("a3", "s2", "mention")],
      latestOrdinals: { s1: 4, s2: 10 },
    })
    const next = applyStreamsReadAllOrdinals(state, [
      { streamId: "s1", lastReadOrdinal: 4 },
      { streamId: "s2", lastReadOrdinal: 10 },
    ])
    expect(next.unreadCounts).toEqual({ s1: 0, s2: 0 })
    expect(next.unreadActivities).toEqual([])
    expect(next.activityCounts).toEqual({})
    expect(next.unreadActivityCount).toBe(0)
  })
})

describe("deriveActivityCounts", () => {
  it("groups by stream and filters mentions", () => {
    const d = deriveActivityCounts([act("a1", "s1", "mention"), act("a2", "s1"), act("a3", "s2", "mention")])
    expect(d.activityCounts).toEqual({ s1: 2, s2: 1 })
    expect(d.mentionCounts).toEqual({ s1: 1, s2: 1 })
    expect(d.unreadActivityCount).toBe(3)
  })
})

describe("upsertActivity", () => {
  it("is idempotent by id — a replayed event never duplicates", () => {
    const once = upsertActivity(makeState(), act("a1", "s1"))
    const twice = upsertActivity(once, act("a1", "s1"))
    expect(twice.unreadActivities).toHaveLength(1)
    expect(twice.unreadActivityCount).toBe(1)
  })

  it("skips self rows (they do not count as unread)", () => {
    const next = upsertActivity(makeState(), act("a1", "s1", "message", { isSelf: true }))
    expect(next.unreadActivities).toHaveLength(0)
    expect(next.unreadActivityCount).toBe(0)
  })
})

describe("dropActivitiesById", () => {
  it("drops only the listed ids across streams and re-derives counts", () => {
    const state = makeState({
      unreadActivities: [act("a1", "s1"), act("a2", "s1"), act("a3", "s2"), act("a4", null)],
    })
    const next = dropActivitiesById(state, ["a1", "a3", "a_unknown"])
    expect(next.unreadActivities.map((a) => a.id)).toEqual(["a2", "a4"])
    expect(next.activityCounts).toEqual({ s1: 1 })
    expect(next.unreadActivityCount).toBe(2)
  })
})

describe("dropReactionActivity", () => {
  const state = makeState({
    unreadActivities: [
      act("a1", "s1", "reaction", { messageId: "m1", actorId: "u2", emoji: "👍" }),
      act("a2", "s1", "reaction", { messageId: "m1", actorId: "u2", emoji: "🎉" }),
    ],
  })

  it("drops only the row matching message + actor + emoji", () => {
    const next = dropReactionActivity(state, { messageId: "m1", actorId: "u2", emoji: "👍" })
    expect(next.unreadActivities.map((a) => a.emoji)).toEqual(["🎉"])
    expect(next.unreadActivityCount).toBe(1)
  })
})

describe("rehomeActivities", () => {
  it("re-homes only the moved messages' rows, leaving the rest in the source stream", () => {
    const state = makeState({ unreadActivities: [act("a1", "s1"), act("a2", "s1"), act("a3", "s3")] })
    // Only a1's message moved; a2 stays in s1.
    const next = rehomeActivities(state, "s1", "s2", ["msg_a1"])
    expect(next.activityCounts).toEqual({ s1: 1, s2: 1, s3: 1 })
    expect(next.unreadActivities.find((a) => a.id === "a1")?.streamId).toBe("s2")
    expect(next.unreadActivities.find((a) => a.id === "a2")?.streamId).toBe("s1")
  })
})

describe("sparse read overlay invariant", () => {
  describe("applyStreamActivityOrdinal (overlay-aware)", () => {
    it("subtracts the overlay when reconstructing the read position", () => {
      // latest 5, unread 1, overlay of 2 above the watermark → watermark = 5-1-2 = 2.
      const seeded = makeState({
        unreadCounts: { s1: 1 },
        latestOrdinals: { s1: 5 },
        readMessageIds: { s1: ["m8", "m9"] },
      })
      // A new other-message arrives: unread rises by one, overlay unchanged.
      const next = applyStreamActivityOrdinal(seeded, "s1", 6, { isOwnMessage: false })
      expect(next.unreadCounts.s1).toBe(2)
      expect(next.latestOrdinals?.s1).toBe(6)
      expect(next.readMessageIds?.s1).toEqual(["m8", "m9"])
    })
  })

  describe("applyStreamReadMessages", () => {
    it("SETs the overlay, max-merges the watermark, and recomputes unread", () => {
      // latest 10, watermark at 4 (unread 6), no overlay yet.
      const seeded = makeState({ unreadCounts: { s1: 6 }, latestOrdinals: { s1: 10 } })
      // A conversation read covers 3 messages above the watermark; watermark unmoved.
      const next = applyStreamReadMessages(seeded, "s1", { readMessageIds: ["m5", "m7", "m9"], lastReadOrdinal: 4 })
      expect(next.readMessageIds?.s1).toEqual(["m5", "m7", "m9"])
      expect(next.unreadCounts.s1).toBe(3) // 10 - 4 - 3
      expect(next.latestOrdinals?.s1).toBe(10)
    })

    it("converges under out-of-order snapshots (later snapshot wins the set)", () => {
      const seeded = makeState({ unreadCounts: { s1: 6 }, latestOrdinals: { s1: 10 } })
      // Snapshot B (watermark 4, overlay 2) then stale snapshot A (watermark 2, overlay 1):
      // the overlay SETs to A's set but the watermark max-merges, so it stays at 4.
      const b = applyStreamReadMessages(seeded, "s1", { readMessageIds: ["m6", "m8"], lastReadOrdinal: 4 })
      const then = applyStreamReadMessages(b, "s1", { readMessageIds: ["m6"], lastReadOrdinal: 2 })
      expect(then.latestOrdinals?.s1).toBe(10)
      expect(then.readMessageIds?.s1).toEqual(["m6"])
      expect(then.unreadCounts.s1).toBe(5) // 10 - 4 - 1 (watermark held at 4)
    })
  })

  describe("applyStreamReadOrdinal readMessageIds param", () => {
    it("SETs the overlay when carried and folds it into unread", () => {
      const seeded = makeState({ unreadCounts: { s1: 6 }, latestOrdinals: { s1: 10 } })
      const next = applyStreamReadOrdinal(seeded, "s1", 5, ["m8"])
      expect(next.readMessageIds?.s1).toEqual(["m8"])
      expect(next.unreadCounts.s1).toBe(4) // 10 - 5 - 1
    })
  })

  describe("applyStreamsReadAllOrdinals clears overlays", () => {
    it("wipes each read stream's overlay set", () => {
      const state = makeState({
        unreadCounts: { s1: 2, s2: 5 },
        latestOrdinals: { s1: 4, s2: 10 },
        readMessageIds: { s1: ["m3"], s2: ["m9", "m10"] },
      })
      const next = applyStreamsReadAllOrdinals(state, [
        { streamId: "s1", lastReadOrdinal: 4 },
        { streamId: "s2", lastReadOrdinal: 10 },
      ])
      expect(next.readMessageIds).toEqual({})
      expect(next.unreadCounts).toEqual({ s1: 0, s2: 0 })
    })
  })
})

describe("applyMovedSourceOrdinal", () => {
  it("SETs the source latest ordinal downward and keeps the read position stable", () => {
    // latest 5, unread 2 → watermark 3. Move drops the source count to 4.
    const state = makeState({ unreadCounts: { s1: 2 }, latestOrdinals: { s1: 5 } })
    const next = applyMovedSourceOrdinal(state, "s1", 4)
    expect(next.latestOrdinals?.s1).toBe(4)
    expect(next.unreadCounts.s1).toBe(1) // 4 - 3
  })

  it("heals the phantom-unread move sequence (activity 2 → move to 1 → read 1 → 0)", () => {
    let state = makeState({ unreadCounts: { s1: 1 }, latestOrdinals: { s1: 1 } })
    state = applyStreamActivityOrdinal(state, "s1", 2, { isOwnMessage: false })
    expect(state.unreadCounts.s1).toBe(2)
    state = applyMovedSourceOrdinal(state, "s1", 1)
    expect(state.latestOrdinals?.s1).toBe(1)
    state = applyStreamReadOrdinal(state, "s1", 1)
    expect(state.unreadCounts.s1).toBe(0)
  })

  it("drops moved ids from the source overlay so a stale entry can't hide genuine unread", () => {
    // Messages 1..5, watermark at 1, m2 overlay-read → unread 3 ({m3,m4,m5}).
    // m2 (overlay-read) + m3 (unread) move to a thread → source count 3.
    // True post-move state: watermark 1, overlay empty, unread 2 ({m4,m5}).
    // With a stale m2 entry the math yields 1 — hiding a genuinely unread row.
    const state = makeState({
      unreadCounts: { s1: 3 },
      latestOrdinals: { s1: 5 },
      readMessageIds: { s1: ["m2"] },
    })
    const next = applyMovedSourceOrdinal(state, "s1", 3, ["m2", "m3"])
    expect(next.readMessageIds).toEqual({})
    expect(next.unreadCounts.s1).toBe(2)
  })
})

describe("dropMessageActivities", () => {
  const state = makeState({
    unreadActivities: [
      act("a1", "s1", "reaction", { messageId: "m1" }),
      act("a2", "s1", "mention", { messageId: "m2" }),
    ],
  })

  it("drops every held row for the deleted message", () => {
    const next = dropMessageActivities(state, "m1")
    expect(next.unreadActivities.map((a) => a.id)).toEqual(["a2"])
    expect(next.unreadActivityCount).toBe(1)
  })
})

describe("reconcileActivities", () => {
  it("replaces the held set wholesale with the server rows", () => {
    const state = makeState({ unreadActivities: [act("a1", "s1"), act("a2", "s2")] })
    const next = reconcileActivities(state, [act("a2", "s2"), act("a3", "s3", "mention")])
    expect(next.unreadActivities.map((a) => a.id)).toEqual(["a2", "a3"])
    expect(next.activityCounts).toEqual({ s2: 1, s3: 1 })
    expect(next.mentionCounts).toEqual({ s3: 1 })
    expect(next.unreadActivityCount).toBe(2)
  })

  it("drops self rows from the server set", () => {
    const state = makeState()
    const next = reconcileActivities(state, [act("a1", "s1"), act("a2", "s1", "message", { isSelf: true })])
    expect(next.unreadActivities.map((a) => a.id)).toEqual(["a1"])
    expect(next.unreadActivityCount).toBe(1)
  })
})

describe("diffCounterStreams", () => {
  it("collects streams whose unread, ordinal, overlay, or held rows changed", () => {
    const prev = makeState({
      unreadCounts: { s1: 1, s2: 0, s5: 2 },
      latestOrdinals: { s1: 5, s2: 3, s5: 9 },
      readMessageIds: { s3: ["m1"] },
      unreadActivities: [act("a1", "s4")],
    })
    const next = makeState({
      unreadCounts: { s1: 2, s2: 0, s5: 2 },
      latestOrdinals: { s1: 6, s2: 3, s5: 9 },
      readMessageIds: { s3: ["m1", "m2"] },
      unreadActivities: [act("a1", "s4"), act("a2", "s6")],
    })
    expect(diffCounterStreams(prev, next)).toEqual(new Set(["s1", "s3", "s6"]))
  })
})

describe("mergeBootstrapUnreadFields", () => {
  const bootstrap = {
    unreadCounts: { s1: 4, s2: 2 },
    messageCounts: { s1: 10, s2: 8 },
    readMessageIds: { s2: ["m1"] },
    mutedStreamIds: ["s9"],
    unreadActivities: [act("a1", "s1"), act("a2", "s2")],
  } as unknown as import("@threahq/types").WorkspaceBootstrap

  it("takes the server snapshot wholesale when nothing local was touched during the fetch", () => {
    const merged = mergeBootstrapUnreadFields(
      bootstrap,
      {
        // Drifted local zero from before the fetch — must lose to the server.
        unreadCounts: { s1: 0 },
        latestOrdinals: { s1: 10 },
        mutedStreamIds: [],
        counterTouchedAt: { s1: Date.now() - 60_000 },
      },
      Date.now() - 1000
    )
    expect(merged.unreadCounts).toEqual({ s1: 4, s2: 2 })
    expect(merged.latestOrdinals).toEqual({ s1: 10, s2: 8 })
    expect(merged.counterTouchedAt).toEqual({})
    expect(merged.unreadActivities.map((a) => a.id).sort()).toEqual(["a1", "a2"])
  })

  it("keeps the local triple (and held rows) only for streams touched during the fetch window", () => {
    const fetchStartedAt = Date.now() - 1000
    const touchedAt = fetchStartedAt + 500
    const merged = mergeBootstrapUnreadFields(
      bootstrap,
      {
        unreadCounts: { s1: 5, s2: 0 },
        latestOrdinals: { s1: 11, s2: 8 },
        readMessageIds: {},
        mutedStreamIds: [],
        unreadActivities: [act("a1", "s1"), act("a3", "s1")],
        counterTouchedAt: { s1: touchedAt, s2: fetchStartedAt - 500 },
      },
      fetchStartedAt
    )
    expect(merged.unreadCounts).toEqual({ s1: 5, s2: 2 })
    expect(merged.latestOrdinals).toEqual({ s1: 11, s2: 8 })
    expect(merged.readMessageIds).toEqual({ s2: ["m1"] })
    expect(merged.unreadActivities.map((a) => a.id).sort()).toEqual(["a1", "a2", "a3"])
    expect(merged.activityCounts).toEqual({ s1: 2, s2: 1 })
    expect(merged.counterTouchedAt).toEqual({ s1: touchedAt })
  })

  it("a mute-only touch does not freeze that stream's counters (and vice versa)", () => {
    const fetchStartedAt = Date.now() - 1000
    const merged = mergeBootstrapUnreadFields(
      bootstrap,
      {
        // s1: drifted local zero + a mute toggle during the fetch. The mute
        // must survive; the counters must still heal from the server.
        unreadCounts: { s1: 0 },
        latestOrdinals: { s1: 10 },
        mutedStreamIds: ["s1"],
        mutedTouchedAt: { s1: fetchStartedAt + 100 },
      },
      fetchStartedAt
    )
    expect(merged.unreadCounts).toEqual({ s1: 4, s2: 2 })
    expect(merged.mutedStreamIds.sort()).toEqual(["s1", "s9"])
    // Counter-touched stream keeps counters but takes server mute membership.
    const counterOnly = mergeBootstrapUnreadFields(
      bootstrap,
      {
        unreadCounts: { s9: 1 },
        latestOrdinals: { s9: 3 },
        mutedStreamIds: [],
        counterTouchedAt: { s9: fetchStartedAt + 100 },
      },
      fetchStartedAt
    )
    expect(counterOnly.unreadCounts.s9).toBe(1)
    expect(counterOnly.mutedStreamIds).toEqual(["s9"])
  })

  it("held membership: a counter-touched stream keeps its local hold, an untouched stream takes the server's", () => {
    const heldBootstrap = {
      ...bootstrap,
      inboxHeldStreamIds: ["s2"],
    } as unknown as import("@threahq/types").WorkspaceBootstrap
    const fetchStartedAt = Date.now() - 1000
    const merged = mergeBootstrapUnreadFields(
      heldBootstrap,
      {
        unreadCounts: { s1: 5 },
        latestOrdinals: { s1: 11 },
        mutedStreamIds: [],
        inboxHeldStreamIds: ["s1"],
        counterTouchedAt: { s1: fetchStartedAt + 500 },
      },
      fetchStartedAt
    )
    // s1 (touched): local hold wins over the server, which had no entry for it.
    // s2 (untouched): server's hold stands even though it wasn't in local state.
    expect(merged.inboxHeldStreamIds.sort()).toEqual(["s1", "s2"])
  })
})

describe("pruneCounterTouches", () => {
  it("keeps stamps at or after the cutoff and drops the rest", () => {
    expect(pruneCounterTouches({ s1: 100, s2: 200, s3: 300 }, 200)).toEqual({ s2: 200, s3: 300 })
    expect(pruneCounterTouches(undefined, 200)).toEqual({})
    expect(pruneCounterTouches({ s1: 100 }, undefined)).toEqual({})
  })
})
