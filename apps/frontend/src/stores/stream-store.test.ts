import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { db, sequenceToNum, type CachedEvent, type CachedStream } from "@/db"
import { computeTimelineHoles } from "@/sync/contiguity"
import {
  TIMELINE_TAIL_EVENTS,
  composeStreamWindow,
  stampStreamEvents,
  loadStreamEvents,
  loadStreamPrefix,
  loadStreamTail,
  unionStreamRanges,
  useStreamEvents,
  useStreamFromStore,
} from "./stream-store"
import {
  getWorkspaceTableSnapshot,
  resetWorkspaceTableRegistry,
  subscribeWorkspaceTable,
} from "./workspace-table-registry"
import { makeCachedStream } from "@/test/workspace-rows"
import { bumpLaterOptimisticAnchors } from "@/sync/stream-sync"
import { requestStreamEventReadRefresh } from "./stream-event-read-refresh"
import { emitDraftPromoted, getDraftPromotionEvents } from "@/lib/draft-promotions"
import { NO_CAPTURE, PerfCapture, armPerfCapture } from "@/lib/perf/capture"

const WORKSPACE_ID = "ws_1"

function makeRealEvent(streamId: string, sequence: string): CachedEvent {
  const sequenceNum = sequenceToNum(sequence)
  return {
    id: `evt_${streamId}_${sequence}`,
    workspaceId: WORKSPACE_ID,
    streamId,
    sequence,
    _sequenceNum: sequenceNum,
    eventType: "message_created",
    payload: { messageId: `evt_${streamId}_${sequence}`, contentMarkdown: sequence },
    actorId: "user_1",
    actorType: "user",
    createdAt: new Date(2026, 0, 1, 0, 0, sequenceNum).toISOString(),
    _cachedAt: Date.now(),
  }
}

async function putRawEvent(event: CachedEvent): Promise<void> {
  const request = indexedDB.open(db.name)
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("eventsByWorkspace", "readwrite")
      transaction.objectStore("eventsByWorkspace").put(event)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

function failed(event: CachedEvent): CachedEvent {
  return { ...event, _status: "failed" }
}

function makeOptimisticEvent(
  streamId: string,
  clientId: string,
  placeholderSeq: string,
  createdAt = new Date(2026, 0, 2).toISOString(),
  anchorSequenceNum?: number
): CachedEvent {
  const sequenceNum = sequenceToNum(placeholderSeq)
  return {
    id: clientId,
    workspaceId: WORKSPACE_ID,
    streamId,
    sequence: placeholderSeq,
    _sequenceNum: sequenceNum,
    eventType: "message_created",
    payload: { messageId: clientId, contentMarkdown: clientId },
    actorId: "user_1",
    actorType: "user",
    createdAt,
    _clientId: clientId,
    _status: "pending",
    _anchorSequenceNum: anchorSequenceNum,
    _cachedAt: Date.now(),
  }
}

describe("loadStreamEvents", () => {
  beforeEach(async () => {
    await db.events.clear()
  })

  it.each([
    ["floored window", () => loadStreamEvents(WORKSPACE_ID, "stream_1", 1)],
    ["capped window", () => loadStreamEvents(WORKSPACE_ID, "stream_1", null)],
    ["initial tail", () => loadStreamTail(WORKSPACE_ID, "stream_1", null, 1)],
  ] as const)("should finish the %s before a later write to another stream", async (_name, read) => {
    const persisted = makeRealEvent("stream_1", "1")
    const pending = makeOptimisticEvent("stream_1", "client_pending", "2")
    await db.events.bulkPut([persisted, pending])
    const completionOrder: string[] = []
    let writer: Promise<void> | undefined
    const interposeWriter = (index: IDBIndex, request: IDBRequest) => {
      if (index.name !== "[workspaceId+streamId+_sequenceNum]") return
      request.addEventListener(
        "success",
        () => {
          if (writer) return
          const transaction = db.backendDB().transaction("eventsByWorkspace", "readwrite")
          writer = new Promise<void>((resolve, reject) => {
            transaction.addEventListener("complete", () => {
              completionOrder.push("later writer")
              resolve()
            })
            transaction.addEventListener("abort", () => reject(transaction.error))
          })
          transaction.objectStore("eventsByWorkspace").put(makeRealEvent("other_stream", "1"))
        },
        { once: true }
      )
    }
    const getAll = IDBIndex.prototype.getAll
    const openCursor = IDBIndex.prototype.openCursor
    const getAllSpy = vi.spyOn(IDBIndex.prototype, "getAll").mockImplementation(function (this: IDBIndex, ...args) {
      const request = getAll.apply(this, args)
      interposeWriter(this, request)
      return request
    })
    const cursorSpy = vi.spyOn(IDBIndex.prototype, "openCursor").mockImplementation(function (this: IDBIndex, ...args) {
      const request = openCursor.apply(this, args)
      interposeWriter(this, request)
      return request
    })
    armPerfCapture(new PerfCapture())
    try {
      const events = await read()
      completionOrder.push("timeline ready")
      await writer
      expect({ events, completionOrder }).toEqual({
        events: [persisted, pending],
        completionOrder: ["timeline ready", "later writer"],
      })
    } finally {
      armPerfCapture(NO_CAPTURE)
      getAllSpy.mockRestore()
      cursorSpy.mockRestore()
      await writer
    }
  })

  it("places optimistic events with Date.now() placeholder seqs after real events in a new channel", async () => {
    // Mirrors the bug scenario: empty channel after refresh, user fires off
    // 5 messages in rapid succession. All 5 are optimistic with placeholder
    // sequences in send order.
    const streamId = "stream_new"
    const t0 = 1714428000000
    await db.events.bulkPut([
      makeOptimisticEvent(streamId, "temp_1", String(t0 + 1)),
      makeOptimisticEvent(streamId, "temp_2", String(t0 + 2)),
      makeOptimisticEvent(streamId, "temp_3", String(t0 + 3)),
      makeOptimisticEvent(streamId, "temp_4", String(t0 + 4)),
      makeOptimisticEvent(streamId, "temp_5", String(t0 + 5)),
    ])

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, null)

    expect(events.map((e) => e.id)).toEqual(["temp_1", "temp_2", "temp_3", "temp_4", "temp_5"])
  })

  it("preserves order across the optimistic→real swap (newly-created channel)", async () => {
    // Bug repro: send 5 messages in a fresh channel. As each acks, the
    // optimistic event is replaced with a real one (server-assigned low seq).
    // The visible array must stay ASC by send order at every step — the just-
    // acked message must not "move up to the top".
    const streamId = "stream_new"
    const t0 = 1714428000000

    // All 5 sent (still pending)
    await db.events.bulkPut([
      makeOptimisticEvent(streamId, "temp_1", String(t0 + 1)),
      makeOptimisticEvent(streamId, "temp_2", String(t0 + 2)),
      makeOptimisticEvent(streamId, "temp_3", String(t0 + 3)),
      makeOptimisticEvent(streamId, "temp_4", String(t0 + 4)),
      makeOptimisticEvent(streamId, "temp_5", String(t0 + 5)),
    ])

    let events = await loadStreamEvents(WORKSPACE_ID, streamId, null)
    expect(events.map((e) => e.id)).toEqual(["temp_1", "temp_2", "temp_3", "temp_4", "temp_5"])

    // Ack message 1: real evt_…_1 takes its place with server seq=1
    await db.transaction("rw", db.events, async () => {
      await db.events.put(makeRealEvent(streamId, "1"))
      await db.events.delete([WORKSPACE_ID, "temp_1"])
    })
    events = await loadStreamEvents(WORKSPACE_ID, streamId, null)
    expect(events.map((e) => e.sequence)).toEqual(["1", String(t0 + 2), String(t0 + 3), String(t0 + 4), String(t0 + 5)])

    // Ack messages 2, 3, 4, 5 in order
    for (const seq of ["2", "3", "4", "5"]) {
      await db.transaction("rw", db.events, async () => {
        await db.events.put(makeRealEvent(streamId, seq))
        await db.events.delete([WORKSPACE_ID, `temp_${seq}`])
      })
    }

    events = await loadStreamEvents(WORKSPACE_ID, streamId, null)
    expect(events.map((e) => e.sequence)).toEqual(["1", "2", "3", "4", "5"])
  })

  it("should show a send once when a reload cut its echo swap short and both rows survive", async () => {
    // The echo transaction puts the real row, then deletes the optimistic row and
    // its pending row. A reload inside it commits the put alone, so IDB holds
    // both rows until the next bootstrap swaps them.
    const streamId = "stream_cut_swap"
    const pending = makeOptimisticEvent(streamId, "temp_cut", String(Date.now()))
    const echo = {
      ...makeRealEvent(streamId, "3"),
      payload: { messageId: "msg_cut", contentMarkdown: "cut", clientMessageId: "temp_cut" },
    }
    await db.events.bulkPut([makeRealEvent(streamId, "1"), makeRealEvent(streamId, "2"), pending, echo])

    const single = await loadStreamEvents(WORKSPACE_ID, streamId, null)
    const anchored = unionStreamRanges(
      await loadStreamPrefix(WORKSPACE_ID, streamId, 1, 2),
      await loadStreamTail(WORKSPACE_ID, streamId, 2)
    )

    expect(single.map((e) => e.id)).toEqual([`evt_${streamId}_1`, `evt_${streamId}_2`, `evt_${streamId}_3`])
    expect(anchored).toEqual(single)
  })

  it("preserves order with a mixed pending+real window (channel with history)", async () => {
    // Channel already has messages 1–3 from a prior session (bootstrap floor=1).
    // User sends a new message — optimistic with placeholder seq lands at end.
    const streamId = "stream_with_history"
    const t0 = 1714428000000

    await db.events.bulkPut([
      makeRealEvent(streamId, "1"),
      makeRealEvent(streamId, "2"),
      makeRealEvent(streamId, "3"),
      makeOptimisticEvent(streamId, "temp_x", String(t0 + 1)),
    ])

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, 1)
    expect(events.map((e) => e.id)).toEqual([
      "evt_stream_with_history_1",
      "evt_stream_with_history_2",
      "evt_stream_with_history_3",
      "temp_x",
    ])
  })

  it("merges failed optimistic events outside the count-capped window by createdAt", async () => {
    const streamId = "stream_fallback"
    const reals: CachedEvent[] = []
    for (let i = 1; i <= 200; i++) {
      reals.push(makeRealEvent(streamId, String(i)))
    }
    const oldFailed = failed(
      makeOptimisticEvent(streamId, "temp_old", "10", new Date(2026, 0, 1, 0, 0, 10).toISOString(), 10)
    )
    await db.events.bulkPut([...reals, oldFailed])

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, null)

    expect(events[0].id).toBe("temp_old")
  })

  it("keeps an editing optimistic row at its anchor", async () => {
    const streamId = "stream_editing"
    const editing = makeOptimisticEvent(streamId, "temp_editing", "1000", "2026-01-01T00:00:01.000Z", 1)
    editing._status = "editing"
    await db.events.bulkPut([
      makeRealEvent(streamId, "1"),
      makeRealEvent(streamId, "2"),
      makeRealEvent(streamId, "3"),
      editing,
    ])

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, 1)

    expect(events.map((event) => event.id)).toEqual([
      "evt_stream_editing_1",
      "temp_editing",
      "evt_stream_editing_2",
      "evt_stream_editing_3",
    ])
  })

  it("starts a clock-skewed failed row after its observed persisted tail", async () => {
    const streamId = "stream_slow_clock"
    const optimistic = failed(
      makeOptimisticEvent(streamId, "temp_slow", "1714428000000", "1990-01-01T00:00:00.000Z", 2)
    )
    await db.events.bulkPut([
      makeRealEvent(streamId, "1"),
      makeRealEvent(streamId, "2"),
      makeRealEvent(streamId, "3"),
      optimistic,
    ])

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, 1)

    expect(events.map((event) => event.id)).toEqual([
      "evt_stream_slow_clock_1",
      "evt_stream_slow_clock_2",
      "temp_slow",
      "evt_stream_slow_clock_3",
    ])
  })

  it("keeps later optimistic sends after an earlier send confirms", async () => {
    const streamId = "stream_partial_ack"
    const first = makeOptimisticEvent(streamId, "temp_first", "1000", "2026-01-01T00:00:01.000Z", 1)
    const second = makeOptimisticEvent(streamId, "temp_second", "1001", "2026-01-01T00:00:02.000Z", 1)
    await db.events.bulkPut([makeRealEvent(streamId, "1"), first, second])

    await db.transaction("rw", db.events, async () => {
      await bumpLaterOptimisticAnchors(WORKSPACE_ID, streamId, first._sequenceNum, 2, first.id)
      await db.events.delete([WORKSPACE_ID, first.id])
      await db.events.put(makeRealEvent(streamId, "2"))
    })

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, 1)

    expect(events.map((event) => event.id)).toEqual([
      "evt_stream_partial_ack_1",
      "evt_stream_partial_ack_2",
      "temp_second",
    ])
  })

  it("lets a failed optimistic command move above newer persisted events", async () => {
    const streamId = "stream_failed_command"
    const failed = makeOptimisticEvent(streamId, "temp_cmd", "1714428000000", "2036-01-01T20:30:00.000Z", 1)
    failed.eventType = "command_dispatched"
    failed._status = "failed"
    failed.payload = { commandId: failed.id, name: "thinking", args: "low", status: "dispatched" }
    const newer = makeRealEvent(streamId, "2")
    newer.createdAt = "2026-01-01T21:13:00.000Z"
    await db.events.bulkPut([makeRealEvent(streamId, "1"), failed, newer])

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, 1)

    expect(events.map((event) => event.id)).toEqual([
      "evt_stream_failed_command_1",
      "temp_cmd",
      "evt_stream_failed_command_2",
    ])
  })

  it("excludes pending events below the floor when one is provided", async () => {
    // Floor-bounded reads must not pull in unsent events with
    // `_sequenceNum < fromSequenceNum`, or the window contract breaks.
    const streamId = "stream_floored"
    await db.events.bulkPut([
      makeRealEvent(streamId, "100"),
      makeRealEvent(streamId, "101"),
      // Pending event below the floor — must be filtered out.
      makeOptimisticEvent(streamId, "temp_below", "50"),
      // Pending event above the floor — must be kept.
      makeOptimisticEvent(streamId, "temp_above", "999999"),
    ])

    const events = await loadStreamEvents(WORKSPACE_ID, streamId, 100)

    expect(events.map((e) => e.id)).toEqual(["evt_stream_floored_100", "evt_stream_floored_101", "temp_above"])
  })
})

describe("useStreamFromStore", () => {
  const REGISTRY_WORKSPACE = "ws_registry"

  function makeStream(id: string, workspaceId: string, overrides: Partial<CachedStream> = {}): CachedStream {
    return makeCachedStream(workspaceId, id, overrides)
  }

  /** Bring up the shared registry entry the fast path reads, and wait for its first emission. */
  async function primeRegistry(workspaceId: string): Promise<() => void> {
    const unsubscribe = subscribeWorkspaceTable(workspaceId, "streams", () => {})
    await waitFor(() => expect(getWorkspaceTableSnapshot(workspaceId, "streams")).toBeDefined())
    return unsubscribe
  }

  let releaseRegistry: (() => void) | null = null

  beforeEach(async () => {
    resetWorkspaceTableRegistry()
    await db.streams.clear()
  })

  afterEach(() => {
    releaseRegistry?.()
    releaseRegistry = null
    resetWorkspaceTableRegistry()
    vi.restoreAllMocks()
  })

  it("a thread row written after its reader mounted resolves and stays live without a per-key read", async () => {
    await db.streams.put(makeStream("stream_root", REGISTRY_WORKSPACE))
    releaseRegistry = await primeRegistry(REGISTRY_WORKSPACE)
    const get = vi.spyOn(db.streams, "get")

    const { result } = renderHook(() => useStreamFromStore(REGISTRY_WORKSPACE, "stream_thread"))
    expect(result.current).toBeUndefined()

    // A socket write landing after the workspace bootstrapped, for a stream no
    // sidebar row holds.
    await db.streams.put(
      makeStream("stream_thread", REGISTRY_WORKSPACE, {
        type: "thread",
        rootStreamId: "stream_root",
        displayName: "first",
      })
    )
    await waitFor(() => expect(result.current?.displayName).toBe("first"))

    await db.streams.put(
      makeStream("stream_thread", REGISTRY_WORKSPACE, {
        type: "thread",
        rootStreamId: "stream_root",
        displayName: "renamed",
      })
    )
    await waitFor(() => expect(result.current?.displayName).toBe("renamed"))
    expect(get).not.toHaveBeenCalled()
  })

  it("each workspace reads its own row when a copied stream id exists in both", async () => {
    await db.streams.bulkPut([
      makeStream("stream_copied", "ws_a", { displayName: "name in a" }),
      makeStream("stream_copied", "ws_b", { displayName: "name in b" }),
    ])

    const inA = renderHook(() => useStreamFromStore("ws_a", "stream_copied"))
    const inB = renderHook(() => useStreamFromStore("ws_b", "stream_copied"))

    await waitFor(() => expect(inA.result.current?.displayName).toBe("name in a"))
    await waitFor(() => expect(inB.result.current?.displayName).toBe("name in b"))
    expect([inA.result.current?.workspaceId, inB.result.current?.workspaceId]).toEqual(["ws_a", "ws_b"])
  })

  it("a row removed from the registry resolves to undefined, never a stale or sentinel value", async () => {
    await db.streams.bulkPut([makeStream("stream_a", REGISTRY_WORKSPACE), makeStream("stream_b", REGISTRY_WORKSPACE)])
    releaseRegistry = await primeRegistry(REGISTRY_WORKSPACE)

    const observed: unknown[] = []
    const { result } = renderHook(() => {
      const row = useStreamFromStore(REGISTRY_WORKSPACE, "stream_a")
      observed.push(row)
      return row
    })
    await waitFor(() => expect(result.current?.id).toBe("stream_a"))

    await db.streams.delete([REGISTRY_WORKSPACE, "stream_a"])

    await waitFor(() => expect(result.current).toBeUndefined())
    for (const value of observed) {
      if (value === undefined) continue
      expect(typeof value).toBe("object")
      expect((value as CachedStream).id).toBe("stream_a")
    }
  })
})

describe("bounded timeline read — tail and prefix", () => {
  const STREAM = "stream_bounded"

  function makeBroadcastEvent(streamId: string, sequence: string, broadcastSequence: string): CachedEvent {
    return { ...makeRealEvent(streamId, sequence), broadcastSequence } as CachedEvent
  }

  /** Seed `count` persisted events at sequences 1..count, inserted reversed. */
  async function seed(count: number, streamId = STREAM): Promise<void> {
    const seqs = Array.from({ length: count }, (_, i) => i + 1)
    await db.events.bulkPut([...seqs].reverse().map((n) => makeRealEvent(streamId, String(n))))
  }

  /** The production union of both ranges, at a given anchor. */
  async function readUnion(streamId: string, floor: number | null, tailFloor: number | null): Promise<CachedEvent[]> {
    const prefix = await loadStreamPrefix(WORKSPACE_ID, streamId, floor, tailFloor)
    const tail = await loadStreamTail(WORKSPACE_ID, streamId, tailFloor, tailFloor === null ? floor : null)
    return unionStreamRanges(prefix, tail)
  }

  beforeEach(async () => {
    await db.events.clear()
  })

  it("the two ranges are disjoint — a boundary row appears once and the union never duplicates an id", async () => {
    // The union is a bare concat with no dedupe: safety rests on the prefix's
    // exclusive upper bound `[floor, tailFloor)` never overlapping the tail's
    // inclusive `[tailFloor, max]`. This pins it — a future write path that
    // re-stamps `_sequenceNum` (or a bounds change to inclusive/inclusive)
    // would surface here as a duplicate React key, not in production.
    await seed(30)
    const tailFloor = 15
    const union = await readUnion(STREAM, 1, tailFloor)
    const boundary = union.filter((e) => e._sequenceNum === tailFloor)
    const ids = union.map((e) => e.id)
    expect({ boundaryCount: boundary.length, unique: new Set(ids).size, total: ids.length }).toEqual({
      boundaryCount: 1,
      unique: 30,
      total: 30,
    })
  })

  it("the union of tail and prefix equals today's single floored read", async () => {
    // The acceptance test: same fixture, both arms, deep-equal.
    await seed(TIMELINE_TAIL_EVENTS + 300)
    await db.events.bulkPut([
      makeOptimisticEvent(STREAM, "temp_pending", String(Date.now())),
      makeOptimisticEvent(STREAM, "temp_failed", String(Date.now() + 1)),
    ])

    const single = await loadStreamEvents(WORKSPACE_ID, STREAM, 50)
    const tailFloor = (await loadStreamTail(WORKSPACE_ID, STREAM, null, 50)).filter((e) => e._status == null)[0]
      ._sequenceNum
    const split = await readUnion(STREAM, 50, tailFloor)

    expect(split).toEqual(single)
  })

  it("an unsent optimistic row above the tail floor is included exactly once", async () => {
    await seed(20)
    await db.events.put(makeOptimisticEvent(STREAM, "temp_new", String(Date.now())))

    const union = await readUnion(STREAM, 1, 15)

    expect(union.filter((e) => e.id === "temp_new")).toHaveLength(1)
    expect(union[union.length - 1].id).toBe("temp_new")

    // And on the pre-anchor emission, where the tail is capped at the newest N:
    // a legacy low-placeholder unsent row sits outside that window and is only
    // in the result because the unanchored tail merges the `_status` index.
    await seed(TIMELINE_TAIL_EVENTS + 50)
    await db.events.put(makeOptimisticEvent(STREAM, "temp_low", "5"))
    const unanchoredTail = await loadStreamTail(WORKSPACE_ID, STREAM, null, 1)
    expect(unanchoredTail.filter((e) => e.id === "temp_low")).toHaveLength(1)
  })

  it("messages arriving during a visit land in the tail, and a stale prefix emission still composes a contiguous window", async () => {
    await db.events.bulkPut(
      Array.from({ length: 20 }, (_, i) => makeBroadcastEvent(STREAM, String(i + 1), String(i + 1)))
    )
    const tailFloor = 15

    // The prefix range is `[floor, tailFloor)`, so nothing arriving above the
    // floor can change it: holding the prefix's resolution is indistinguishable
    // from letting it re-run, which is why emission skew cannot uncover a range.
    const stalePrefix = await loadStreamPrefix(WORKSPACE_ID, STREAM, 1, tailFloor)
    await db.events.bulkPut(
      Array.from({ length: 3 }, (_, i) => makeBroadcastEvent(STREAM, String(i + 21), String(i + 21)))
    )
    const freshPrefix = await loadStreamPrefix(WORKSPACE_ID, STREAM, 1, tailFloor)
    expect(freshPrefix).toEqual(stalePrefix)

    const tail = await loadStreamTail(WORKSPACE_ID, STREAM, tailFloor, null)
    const union = unionStreamRanges(stalePrefix, tail)

    expect(union.map((e) => e._sequenceNum)).toEqual(Array.from({ length: 23 }, (_, i) => i + 1))
    expect(computeTimelineHoles(union)).toEqual([])
  })

  it("nothing already rendered vanishes at any intermediate step of an older-page load", async () => {
    await seed(300)
    const tailFloor = 251

    const rendered = await readUnion(STREAM, 200, tailFloor)
    const renderedIds = rendered.map((e) => e.id)
    const widenedPrefix = await loadStreamPrefix(WORKSPACE_ID, STREAM, 150, tailFloor)
    const tail = await loadStreamTail(WORKSPACE_ID, STREAM, tailFloor, null)

    // Both interleavings of the two arms' emissions, and the fully-settled state.
    const steps = [
      unionStreamRanges(await loadStreamPrefix(WORKSPACE_ID, STREAM, 200, tailFloor), tail),
      unionStreamRanges(widenedPrefix, tail),
    ]
    for (const step of steps) {
      const ids = new Set(step.map((e) => e.id))
      expect(renderedIds.filter((id) => !ids.has(id))).toEqual([])
    }
    expect(steps[1].map((e) => e._sequenceNum)).toEqual(Array.from({ length: 151 }, (_, i) => i + 150))

    // Neutralisation: the refuted design raised the tail floor on an older page.
    // With the floor raised, the old prefix no longer reaches the new tail and
    // rows the user was looking at disappear — this test fails against it.
    const raisedTail = await loadStreamTail(WORKSPACE_ID, STREAM, 261, null)
    const raisedIds = new Set(
      unionStreamRanges(await loadStreamPrefix(WORKSPACE_ID, STREAM, 200, tailFloor), raisedTail).map((e) => e.id)
    )
    expect(renderedIds.filter((id) => !raisedIds.has(id)).length).toBeGreaterThan(0)
  })

  it("should keep each read stamp when two reads share one result array", () => {
    const shared = [makeBroadcastEvent(STREAM, "1", "1"), makeBroadcastEvent(STREAM, "2", "2")]

    const prefix = stampStreamEvents(shared, WORKSPACE_ID, STREAM, null)
    const tail = stampStreamEvents(shared, WORKSPACE_ID, STREAM, 2)

    expect({ prefixFloor: prefix.__tailFloor, tailFloor: tail.__tailFloor, distinct: prefix !== tail }).toEqual({
      prefixFloor: null,
      tailFloor: 2,
      distinct: true,
    })
  })

  it("a message arriving mid-latch never composes a window with a hole in it", async () => {
    // The pre-latch tail is the UNANCHORED capped read, whose lower bound moves
    // with every arriving message. Pairing it with an anchored prefix drops the
    // sequence at the tail floor, so the composition gates on both stamps.
    await db.events.bulkPut(
      Array.from({ length: 260 }, (_, i) => makeBroadcastEvent(STREAM, String(i + 1), String(i + 1)))
    )
    const holesAt: unknown[][] = []
    const track = (window: CachedEvent[] | undefined) => {
      if (window) holesAt.push(computeTimelineHoles(window))
      return window ?? null
    }

    // 1. Pre-latch: unstamped prefix (today's whole floored read) + unanchored tail.
    const prefixPre = stampStreamEvents(await loadStreamEvents(WORKSPACE_ID, STREAM, 1), WORKSPACE_ID, STREAM, null)
    const tailPre = stampStreamEvents(await loadStreamTail(WORKSPACE_ID, STREAM, null, 1), WORKSPACE_ID, STREAM, null)
    const windowPre = track(composeStreamWindow(prefixPre, tailPre, null))

    // 2. The tail floor latches at the oldest persisted row of that emission.
    const tailFloor = tailPre[0]._sequenceNum
    expect(tailFloor).toBe(61)

    // 3. A message arrives before the anchored reads resolve, so the still-live
    //    unanchored query re-emits shifted up by one: `[62..261]`, not `[61..261]`.
    await db.events.put(makeBroadcastEvent(STREAM, "261", "261"))
    const tailStale = stampStreamEvents(await loadStreamTail(WORKSPACE_ID, STREAM, null, 1), WORKSPACE_ID, STREAM, null)
    expect(tailStale[0]._sequenceNum).toBe(62)

    // 4. The anchored prefix resolves first — the exact interleave. Composing it
    //    with the stale tail would omit sequence 61.
    const prefixAnchored = stampStreamEvents(
      await loadStreamPrefix(WORKSPACE_ID, STREAM, 1, tailFloor),
      WORKSPACE_ID,
      STREAM,
      tailFloor
    )
    const windowSkewed = track(composeStreamWindow(prefixAnchored, tailStale, windowPre))
    expect(windowSkewed).toBe(windowPre)

    // 5. The anchored tail resolves; both stamps agree and the window settles.
    const tailAnchored = stampStreamEvents(
      await loadStreamTail(WORKSPACE_ID, STREAM, tailFloor, null),
      WORKSPACE_ID,
      STREAM,
      tailFloor
    )
    const windowFinal = track(composeStreamWindow(prefixAnchored, tailAnchored, windowSkewed))

    expect(windowFinal?.map((e) => e._sequenceNum)).toEqual(Array.from({ length: 261 }, (_, i) => i + 1))
    expect(holesAt).toEqual([[], [], []])

    // Neutralisation: without the tail's own stamp the gate can only compare the
    // prefix, so the skewed step composes and sequence 61 goes missing.
    const ungated = unionStreamRanges(prefixAnchored, tailStale)
    expect(ungated.map((e) => e._sequenceNum)).not.toContain(61)
    expect(computeTimelineHoles(ungated)).toEqual([
      { afterEventId: `evt_${STREAM}_60`, afterSequence: "60", missingCount: 1 },
    ])
  })

  it("a hole in the broadcast chain is still detected across the tail/prefix boundary", async () => {
    // Broadcast slot 15 never arrived; the gap straddles a tail floor of 16, so
    // the row before the hole is in the prefix and the row after it is in the tail.
    await db.events.bulkPut([
      ...Array.from({ length: 14 }, (_, i) => makeBroadcastEvent(STREAM, String(i + 1), String(i + 1))),
      ...Array.from({ length: 5 }, (_, i) => makeBroadcastEvent(STREAM, String(i + 16), String(i + 16))),
    ])

    const union = await readUnion(STREAM, 1, 16)

    expect(union.map((e) => e._sequenceNum)).toEqual([
      ...Array.from({ length: 14 }, (_, i) => i + 1),
      16,
      17,
      18,
      19,
      20,
    ])
    expect(computeTimelineHoles(union)).toEqual([
      { afterEventId: `evt_${STREAM}_14`, afterSequence: "14", missingCount: 1 },
    ])
  })
})

describe("useStreamEvents across a draft promotion", () => {
  beforeEach(async () => {
    await db.events.clear()
  })

  it("paints the moved rows under the real id before its live query resolves, then releases them", async () => {
    const draftId = "draft_promo_hook"
    const realId = "stream_promo_hook"
    const moved: CachedEvent = { ...makeRealEvent(realId, String(Date.now())), id: "temp_promo", _status: "pending" }
    await db.events.put(moved)
    emitDraftPromoted({ draftId, realStreamId: realId, workspaceId: WORKSPACE_ID, events: [moved] })

    const { result } = renderHook(() => useStreamEvents(WORKSPACE_ID, realId, null))

    // Spread off the window's `__workspaceId`/`__streamId`/`__tailFloor` stamps so the rows
    // themselves are what gets compared.
    expect(result.current?.map((event) => ({ ...event }))).toEqual([moved])
    await waitFor(() => expect(getDraftPromotionEvents(WORKSPACE_ID, realId)).toBeNull())
    expect(result.current?.map((event) => ({ ...event }))).toEqual([moved])
  })

  it("keeps the draft id painted after its rows moved onto the real stream", async () => {
    const draftId = "draft_promo_moved"
    const realId = "stream_promo_moved"
    const moved: CachedEvent = { ...makeRealEvent(realId, String(Date.now())), id: "temp_moved", _status: "pending" }
    await db.events.put(moved)
    emitDraftPromoted({ draftId, realStreamId: realId, workspaceId: WORKSPACE_ID, events: [moved] })

    const { result } = renderHook(() => useStreamEvents(WORKSPACE_ID, draftId, null))

    await waitFor(() => expect(result.current).toBeDefined())
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(result.current?.map((event) => event.id)).toEqual(["temp_moved"])
    expect(getDraftPromotionEvents(WORKSPACE_ID, draftId)).toEqual([moved])
  })

  it("should not paint another workspace's handoff rows when a copied stream id is read", async () => {
    const realId = "stream_promo_copied"
    const moved: CachedEvent = {
      ...makeRealEvent(realId, String(Date.now())),
      workspaceId: "ws_a",
      id: "temp_copied",
      _status: "pending",
    }
    emitDraftPromoted({ draftId: "draft_promo_copied", realStreamId: realId, workspaceId: "ws_a", events: [moved] })

    const { result } = renderHook(() => useStreamEvents("ws_b", realId, null))

    await waitFor(() => expect(result.current).toBeDefined())
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(result.current?.map((event) => event.id)).toEqual([])
  })
})

describe("useStreamEvents with the bounded read armed", () => {
  const STREAM = "stream_hook_bounded"
  const OTHER = "stream_hook_other"

  async function seed(streamId: string, count: number, from = 1): Promise<void> {
    await db.events.bulkPut(Array.from({ length: count }, (_, i) => makeRealEvent(streamId, String(from + i))))
  }

  beforeEach(async () => {
    await db.events.clear()
  })

  it("re-reads IDB on resume when a frozen page missed the service worker's write notification", async () => {
    await seed(STREAM, 1)
    const { result } = renderHook(() => useStreamEvents(WORKSPACE_ID, STREAM, 1))
    await waitFor(() => expect(result.current?.map((event) => event.sequence)).toEqual(["1"]))

    await putRawEvent(makeRealEvent(STREAM, "2"))
    expect(
      (await db.events.where("[workspaceId+streamId]").equals([WORKSPACE_ID, STREAM]).toArray()).map(
        (event) => event.sequence
      )
    ).toEqual(["1", "2"])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(result.current?.map((event) => event.sequence)).toEqual(["1"])

    await act(() => requestStreamEventReadRefresh(WORKSPACE_ID, [STREAM]))

    await waitFor(() => expect(result.current?.map((event) => event.sequence)).toEqual(["1", "2"]))
  })

  // Bites the stale-stream guard as a whole; the tail half of that guard is
  // defensive only, since the anchor can only latch from a tail already stamped
  // for the current stream.
  it("never returns a window mixing two streams while a switch is in flight", async () => {
    await seed(STREAM, 40)
    await seed(OTHER, 40)

    const seen: (CachedEvent[] | undefined)[] = []
    const { result, rerender } = renderHook(
      ({ streamId }: { streamId: string }) => {
        const events = useStreamEvents(WORKSPACE_ID, streamId, 1)
        seen.push(events)
        return events
      },
      { initialProps: { streamId: STREAM } }
    )
    await waitFor(() => expect(result.current?.length).toBe(40))

    rerender({ streamId: OTHER })
    await waitFor(() => expect(result.current?.[0]?.streamId).toBe(OTHER))

    for (const events of seen) {
      if (!events) continue
      expect(new Set(events.map((e) => e.streamId)).size).toBe(1)
    }
  })
})

describe("timeline reads when two workspaces hold the same stream", () => {
  const STREAM = "stream_copied"

  function inWorkspace(workspaceId: string, sequence: string): CachedEvent {
    return {
      ...makeRealEvent(STREAM, sequence),
      workspaceId,
      payload: { messageId: `msg_${sequence}`, contentMarkdown: `${workspaceId}:${sequence}` },
    }
  }

  const rowsA = ["1", "2", "3"].map((sequence) => inWorkspace("ws_a", sequence))
  const rowsB = ["1", "2", "3"].map((sequence) => inWorkspace("ws_b", sequence))
  const unsentInB: CachedEvent = { ...makeOptimisticEvent(STREAM, "temp_b", "1000"), workspaceId: "ws_b" }

  beforeEach(async () => {
    await db.events.clear()
    await db.events.bulkPut([...rowsA, ...rowsB, unsentInB])
  })

  it("should return only this workspace's rows from every bounded and unbounded read", async () => {
    const read = async (workspaceId: string) => ({
      all: await loadStreamEvents(workspaceId, STREAM, null),
      floored: await loadStreamEvents(workspaceId, STREAM, 2),
      unanchoredTail: await loadStreamTail(workspaceId, STREAM, null),
      anchoredTail: await loadStreamTail(workspaceId, STREAM, 2),
      prefix: await loadStreamPrefix(workspaceId, STREAM, 1, 3),
    })

    expect({ a: await read("ws_a"), b: await read("ws_b"), c: await read("ws_c") }).toEqual({
      a: {
        all: rowsA,
        floored: rowsA.slice(1),
        unanchoredTail: rowsA,
        anchoredTail: rowsA.slice(1),
        prefix: rowsA.slice(0, 2),
      },
      b: {
        all: [...rowsB, unsentInB],
        floored: [...rowsB.slice(1), unsentInB],
        unanchoredTail: [...rowsB, unsentInB],
        anchoredTail: [...rowsB.slice(1), unsentInB],
        prefix: rowsB.slice(0, 2),
      },
      c: { all: [], floored: [], unanchoredTail: [], anchoredTail: [], prefix: [] },
    })
  })
})
