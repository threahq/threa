import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PendingMessagesProvider, ServicesProvider, usePendingMessages, type StreamService } from "@/contexts"
import type { StreamEvent } from "@threahq/types"
import { db, type CachedEvent } from "@/db"
import { loadStreamPrefix, loadStreamTail, unionStreamRanges } from "@/stores/stream-store"
import { beginApplyWindow, endApplyWindow, resetApplyWindow } from "@/stores/apply-window"
import {
  computeTimelineLoadState,
  filterEventsForDisplay,
  getCachedWindowFloor,
  getDisplayFloor,
  getMinimumSequence,
  getNextBootstrapFloorState,
  getRenderableEvents,
  getEffectiveEvents,
  cacheToIndexedDB,
  useEvents,
} from "./use-events"
import * as streamStoreModule from "@/stores/stream-store"
import { streamKeys } from "./use-streams"

describe("useEvents helpers", () => {
  it("uses the lower older-page floor when scrollback extends past bootstrap", () => {
    const bootstrapFloor = getMinimumSequence([{ sequence: "100" }, { sequence: "120" }, { sequence: "150" }])
    const olderFloor = getMinimumSequence([{ sequence: "50" }, { sequence: "75" }])

    expect(getDisplayFloor(bootstrapFloor, olderFloor)).toBe(50n)
  })

  it("limits pre-bootstrap cached history to a bootstrap-sized window", () => {
    const cachedWindowFloor = getCachedWindowFloor(
      [{ sequence: "10" }, { sequence: "20" }, { sequence: "30" }, { sequence: "40" }, { sequence: "50" }],
      3
    )

    const displayed = filterEventsForDisplay(
      [{ sequence: "10" }, { sequence: "20" }, { sequence: "30" }, { sequence: "40" }, { sequence: "50" }],
      cachedWindowFloor
    )

    expect(cachedWindowFloor).toBe(30n)
    expect(displayed.map((event) => event.sequence)).toEqual(["30", "40", "50"])
  })

  it("resets the bootstrap floor when reconnect replace increments windowVersion", () => {
    const initial = getNextBootstrapFloorState(null, "stream_1", 100n, 0)
    const appendRefetch = getNextBootstrapFloorState(initial.state, "stream_1", 140n, 0)
    const replaceRefetch = getNextBootstrapFloorState(appendRefetch.state, "stream_1", 200n, 1)

    expect(initial.floor).toBe(100n)
    expect(appendRefetch.floor).toBe(100n)
    expect(replaceRefetch.floor).toBe(200n)
  })
})

describe("computeTimelineLoadState", () => {
  it("stays blank while IDB is resolving within the grace window", () => {
    expect(
      computeTimelineLoadState({
        idbResolved: false,
        hasAnyEvents: false,
        bootstrapSettled: false,
        idbResolveTimedOut: false,
      })
    ).toEqual({ isLoading: false, isConfirmedEmpty: false })
  })

  it("keeps a skeleton (never 'No messages yet') when IDB is empty and the socket-gated bootstrap has not answered", () => {
    expect(
      computeTimelineLoadState({
        idbResolved: true,
        hasAnyEvents: false,
        bootstrapSettled: false,
        idbResolveTimedOut: true,
      })
    ).toEqual({ isLoading: true, isConfirmedEmpty: false })
  })

  it("shows confirmed-empty only once the bootstrap has produced a definitive answer", () => {
    expect(
      computeTimelineLoadState({
        idbResolved: true,
        hasAnyEvents: false,
        bootstrapSettled: true,
        idbResolveTimedOut: false,
      })
    ).toEqual({ isLoading: false, isConfirmedEmpty: true })
  })
})

describe("getRenderableEvents", () => {
  it("renders the full cached set rather than nothing when the floor would hide every event", () => {
    const cached = [{ sequence: "10" }, { sequence: "20" }, { sequence: "30" }]
    expect(getRenderableEvents(cached, 100n)).toBe(cached)
  })
})

describe("getEffectiveEvents", () => {
  it("should render bootstrap events when IDB resolved empty and the bootstrap has events", () => {
    const bootstrap = [{ sequence: "1" }, { sequence: "2" }]
    const idb = [{ sequence: "3" }]

    expect({
      idbEmpty: getEffectiveEvents(true, [], bootstrap),
      idbHasEvents: getEffectiveEvents(true, idb, bootstrap),
      idbResolving: getEffectiveEvents(false, [], bootstrap),
    }).toEqual({ idbEmpty: bootstrap, idbHasEvents: idb, idbResolving: [] })
  })
})

describe("cacheToIndexedDB healed thread stats", () => {
  beforeEach(async () => {
    await db.events.clear()
  })

  it("should keep threadId/replyCount/threadSummary on a cached anchor when a paged fetch returns it unenriched", async () => {
    const anchor = {
      id: "evt_anchor",
      streamId: "stream_1",
      sequence: "10",
      eventType: "message_created" as const,
      payload: { messageId: "msg_anchor", contentMarkdown: "edited" },
      actorId: "usr_1",
      actorType: "user" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
    } as StreamEvent
    const healed = { threadId: "stream_thread", replyCount: 3, threadSummary: { lastReplyAt: "x" } }
    await db.events.put({
      ...anchor,
      workspaceId: "ws_1",
      payload: { messageId: "msg_anchor", contentMarkdown: "original", ...healed },
      _sequenceNum: 10,
      _cachedAt: 1,
    } as CachedEvent)

    await cacheToIndexedDB("ws_1", "stream_1", [anchor])

    expect((await db.events.get(["ws_1", "evt_anchor"]))?.payload).toEqual({
      messageId: "msg_anchor",
      contentMarkdown: "edited",
      ...healed,
    })
  })
})

describe("cacheToIndexedDB with eventWriteChunking on", () => {
  beforeEach(async () => {
    await db.events.clear()
    await db.workspaceMetadata.clear()
    await db.workspaceMetadata.put({
      id: "ws_1",
      workspaceId: "ws_1",
      emojis: [],
      emojiWeights: {},
      commands: [],
      featureFlags: { workspace: { eventWriteChunking: "on" }, user: {} },
      _cachedAt: 1,
    } as unknown as Parameters<typeof db.workspaceMetadata.put>[0])
  })

  function page(count: number, from: number): StreamEvent[] {
    return Array.from({ length: count }, (_, i) => ({
      id: `evt_${from + i}`,
      streamId: "stream_1",
      sequence: String(from + i),
      eventType: "message_created" as const,
      payload: { messageId: `evt_${from + i}`, contentMarkdown: "hi" },
      actorId: "usr_1",
      actorType: "user" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
    })) as StreamEvent[]
  }

  it("an older page still lands in the timeline window after chunked writing", async () => {
    await cacheToIndexedDB("ws_1", "stream_1", page(50, 100))
    await cacheToIndexedDB("ws_1", "stream_1", page(50, 50))

    const cached = await db.events.where("[workspaceId+streamId]").equals(["ws_1", "stream_1"]).toArray()
    expect(cached).toHaveLength(100)

    const displayFloor = getDisplayFloor(getMinimumSequence(page(50, 100)), getMinimumSequence(page(50, 50)))
    expect(getRenderableEvents(cached, displayFloor)).toHaveLength(100)
  })
})

describe("useEvents live-tail jump bridge", () => {
  const workspaceId = "ws_push"
  const streamId = "stream_push"
  const getEventsAround = vi.fn<StreamService["getEventsAround"]>()
  const getEvents = vi.fn<StreamService["getEvents"]>()

  function event(id: string, sequence: number, targetStreamId = streamId): CachedEvent {
    return {
      id: `event_${id}`,
      workspaceId,
      streamId: targetStreamId,
      sequence: String(sequence),
      broadcastSequence: String(sequence),
      _sequenceNum: sequence,
      _cachedAt: 1,
      eventType: "message_created",
      payload: { messageId: `msg_${id}`, contentMarkdown: id },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(2026, 0, 1, 0, 0, sequence).toISOString(),
    }
  }

  function cachedRowsFor(rowsByStream: Record<string, CachedEvent[]>) {
    return (requestedWorkspaceId: string, requestedStreamId: string | undefined) =>
      requestedWorkspaceId === workspaceId && requestedStreamId ? (rowsByStream[requestedStreamId] ?? []) : []
  }

  function wrapper(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ServicesProvider, {
          services: { streams: { getEventsAround, getEvents } as unknown as StreamService },
          children: createElement(PendingMessagesProvider, undefined, children),
        })
      )
    }
  }

  beforeEach(async () => {
    vi.restoreAllMocks()
    getEventsAround.mockReset()
    getEvents.mockReset()
    await db.events.clear()
  })

  it("renders a fetched latest message even when the IndexedDB observer misses the write", async () => {
    const stale = event("stale", 1)
    const target = event("target", 2)
    vi.spyOn(streamStoreModule, "useStreamEvents").mockImplementation(cachedRowsFor({ [streamId]: [stale] }))
    getEventsAround.mockResolvedValue({
      events: [stale, target],
      hasOlder: false,
      hasNewer: false,
    })

    const { result } = renderHook(() => useEvents(workspaceId, streamId), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.events.map((candidate) => candidate.id)).toEqual([stale.id]))

    let jumpResult: boolean | "superseded" | undefined
    await act(async () => {
      jumpResult = await result.current.jumpToEvent("msg_target")
    })

    expect(jumpResult).toBe(true)
    expect(result.current.isJumpMode).toBe(false)
    expect(result.current.events.map((candidate) => candidate.id)).toEqual([stale.id, target.id])
    expect(getEventsAround).toHaveBeenCalledWith(workspaceId, streamId, "msg_target", 50)
  })

  it("does not show a published row beside its echo when only the bridge carries the echo", async () => {
    const stale = event("stale", 1)
    const echo = { ...event("echo", 2), payload: { messageId: "msg_echo", clientMessageId: "temp_sent" } }
    vi.spyOn(streamStoreModule, "useStreamEvents").mockImplementation(cachedRowsFor({ [streamId]: [stale] }))
    getEventsAround.mockResolvedValue({ events: [stale, echo], hasOlder: false, hasNewer: false })

    const { result } = renderHook(
      () => ({ timeline: useEvents(workspaceId, streamId), pending: usePendingMessages() }),
      { wrapper: wrapper() }
    )
    act(() => result.current.pending.publishOptimisticEvent({ ...event("sent", 5), id: "temp_sent" }))
    expect(result.current.timeline.events.map((candidate) => candidate.id)).toEqual([stale.id, "temp_sent"])

    await act(async () => {
      await result.current.timeline.jumpToEvent("msg_echo")
    })

    expect(result.current.timeline.events.map((candidate) => candidate.id)).toEqual([stale.id, echo.id])
  })

  it("keeps a jumped-to window current and rejoins the live tail once its newer pages reach the end", async () => {
    const [target, between, latest] = [event("target", 2), event("between", 3), event("latest", 4)]
    vi.spyOn(streamStoreModule, "useStreamEvents").mockImplementation(cachedRowsFor({ [streamId]: [latest] }))
    getEventsAround.mockResolvedValue({ events: [target], hasOlder: true, hasNewer: true })
    getEvents.mockResolvedValue({ events: [between, latest] })

    const { result } = renderHook(() => useEvents(workspaceId, streamId), { wrapper: wrapper() })
    await act(async () => {
      await result.current.jumpToEvent("msg_target")
    })
    expect(result.current.isJumpMode).toBe(true)

    await act(async () => {
      await db.events.update([workspaceId, target.id], {
        payload: { messageId: "msg_target", contentMarkdown: "edited" },
        _patchedAt: 2,
      })
    })
    await waitFor(() =>
      expect(result.current.events.map((candidate) => candidate.payload)).toEqual([
        { messageId: "msg_target", contentMarkdown: "edited" },
      ])
    )

    act(() => void result.current.fetchNewerEvents())
    await waitFor(() => expect(result.current.isJumpMode).toBe(false))
    expect(result.current.events.map((candidate) => candidate.id)).toEqual([target.id, between.id, latest.id])
    expect(getEvents).toHaveBeenCalledWith(workspaceId, streamId, { after: "2", limit: 50 })
  })

  async function rejoinedHistory() {
    const history = Array.from({ length: 250 }, (_, index) => event(`${index + 1}`, index + 1))
    const span = (from: number, to: number) => history.slice(Math.max(0, from - 1), to)
    const sequences = (from: number, to: number) => span(from, to).map((row) => row._sequenceNum)
    getEventsAround.mockResolvedValue({ events: span(15, 64), hasOlder: true, hasNewer: true })
    getEvents.mockImplementation(async (_workspaceId, _streamId, params) => ({
      events: params?.before
        ? span(Number(params.before) - 50, Number(params.before) - 1)
        : span(Number(params?.after) + 1, Math.min(110, Number(params?.after) + 50)),
    }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const replaceLiveWindow = async (from: number, to: number, windowVersion: number) => {
      await db.events.bulkPut(span(from, to))
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), {
        events: span(from, to),
        latestSequence: String(to),
        hasOlderEvents: true,
        windowFloor: String(from),
        windowVersion,
      })
    }
    await replaceLiveWindow(61, 110, 0)
    const { result } = renderHook(() => useEvents(workspaceId, streamId), { wrapper: wrapper(queryClient) })
    const shown = () => result.current.events.map((candidate) => Number(candidate.sequence))
    await waitFor(() => expect(shown()).toEqual(sequences(61, 110)))

    await act(async () => {
      await result.current.jumpToEvent("msg_40")
    })
    act(() => void result.current.fetchOlderEvents())
    await waitFor(() => expect(shown()).toEqual(sequences(1, 64)))
    act(() => void result.current.fetchNewerEvents())
    await waitFor(() => expect(result.current.isJumpMode).toBe(false))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect(shown()).toEqual(sequences(1, 110))
    return { result, shown, sequences, replaceLiveWindow }
  }

  it("keeps the older pages after rejoining the live tail, without a row that moved to another stream", async () => {
    const { shown, sequences } = await rejoinedHistory()
    const withoutMoved = sequences(1, 110).filter((sequence) => sequence !== 50 && sequence !== 105)

    await act(async () => {
      await db.events.bulkDelete([
        [workspaceId, "event_50"],
        [workspaceId, "event_105"],
      ])
    })
    await waitFor(() => expect(shown()).toEqual(withoutMoved))

    await act(async () => {
      await db.events.put({ ...event("50", 3, "stream_thread"), _cachedAt: 2 })
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect(shown()).toEqual(withoutMoved)
  })

  it("lets go of the rejoined history when a reconnect replaces the live window beyond it", async () => {
    const { result, shown, sequences, replaceLiveWindow } = await rejoinedHistory()

    await act(async () => {
      await replaceLiveWindow(201, 250, 1)
    })
    await waitFor(() => expect(shown()).toEqual(sequences(201, 250)))
    expect(result.current.holes).toEqual([])
  })

  it("should not show the previous stream's jump window when the stream switches mid-jump", async () => {
    const otherStreamId = "stream_other"
    const before = event("before", 1)
    const target = event("target", 2)
    const otherTail = event("other", 1, otherStreamId)
    vi.spyOn(streamStoreModule, "useStreamEvents").mockImplementation(
      cachedRowsFor({ [streamId]: [before], [otherStreamId]: [otherTail] })
    )
    let resolveAround: (response: Awaited<ReturnType<StreamService["getEventsAround"]>>) => void = () => {}
    getEventsAround.mockReturnValue(new Promise((resolve) => (resolveAround = resolve)))

    const { result, rerender } = renderHook(({ id }) => useEvents(workspaceId, id), {
      wrapper: wrapper(),
      initialProps: { id: streamId },
    })
    await waitFor(() => expect(result.current.events.map((candidate) => candidate.id)).toEqual([before.id]))

    let jump: Promise<boolean | "superseded"> = Promise.resolve(false)
    act(() => {
      jump = result.current.jumpToEvent("msg_target")
    })
    rerender({ id: otherStreamId })
    await waitFor(() => expect(result.current.events.map((candidate) => candidate.id)).toEqual([otherTail.id]))

    await act(async () => {
      resolveAround({ events: [before, target], hasOlder: true, hasNewer: true })
      await jump
    })

    expect({
      events: result.current.events.map((candidate) => candidate.id),
      isJumpMode: result.current.isJumpMode,
    }).toEqual({ events: [otherTail.id], isJumpMode: false })
  })

  it("should ignore a jump resolution superseded by a newer jump, and an ownership-checked cancel must not kill the newer jump", async () => {
    const stale = event("stale", 1)
    vi.spyOn(streamStoreModule, "useStreamEvents").mockImplementation(cachedRowsFor({ [streamId]: [stale] }))
    let resolveOlder!: (value: Awaited<ReturnType<StreamService["getEventsAround"]>>) => void
    let resolveNewer!: (value: Awaited<ReturnType<StreamService["getEventsAround"]>>) => void
    getEventsAround
      .mockImplementationOnce(() => new Promise((resolve) => (resolveOlder = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNewer = resolve)))
    const { result } = renderHook(() => useEvents(workspaceId, streamId), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.events.map((candidate) => candidate.id)).toEqual([stale.id]))

    let older!: Promise<boolean | "superseded">
    let newer!: Promise<boolean | "superseded">
    act(() => {
      older = result.current.jumpToEvent("msg_tail")
    })
    const olderGeneration = result.current.currentJumpGeneration()
    act(() => {
      newer = result.current.jumpToEvent("msg_mid")
    })
    act(() => result.current.cancelPendingJump(olderGeneration))
    const mid = event("mid", 5)
    await act(async () => {
      resolveNewer({ events: [mid], hasOlder: true, hasNewer: true })
      await newer
    })
    await act(async () => {
      resolveOlder({ events: [stale, event("tail", 9)], hasOlder: false, hasNewer: false })
      await older
    })

    expect({
      older: await older,
      newer: await newer,
      isJumpMode: result.current.isJumpMode,
      events: result.current.events.map((candidate) => candidate.id),
    }).toEqual({ older: "superseded", newer: true, isJumpMode: true, events: [mid.id] })
  })
})

describe("useEvents published send rows", () => {
  const workspaceId = "ws_publish"
  const streamId = "stream_publish"

  function row(id: string, sequence: number, extra: Partial<CachedEvent> = {}): CachedEvent {
    return {
      id,
      workspaceId,
      streamId,
      sequence: String(sequence),
      _sequenceNum: sequence,
      _cachedAt: 1,
      eventType: "message_created",
      payload: { messageId: id, contentMarkdown: id },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(2026, 0, 1, 0, 0, sequence).toISOString(),
      ...extra,
    }
  }

  function wrapper() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return function Wrapper({ children }: { children: ReactNode }) {
      return createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ServicesProvider, {
          services: { streams: {} as unknown as StreamService },
          children: createElement(PendingMessagesProvider, undefined, children),
        })
      )
    }
  }

  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.events.clear()
  })
  afterEach(() => resetApplyWindow())

  it("shows a published row at the tail before the cache carries it, and once after the echo replaces it", async () => {
    const earlier = row("event_earlier", 1)
    const sent = row("temp_sent", 5, { _clientId: "temp_sent", _status: "pending" })
    let cached: CachedEvent[] = [earlier]
    vi.spyOn(streamStoreModule, "useStreamEvents").mockImplementation(() => cached)

    const { result, rerender } = renderHook(
      () => ({ timeline: useEvents(workspaceId, streamId), pending: usePendingMessages() }),
      { wrapper: wrapper() }
    )
    await waitFor(() => expect(result.current.timeline.events.map((event) => event.id)).toEqual([earlier.id]))

    act(() => result.current.pending.publishOptimisticEvent(sent))
    expect(result.current.timeline.events.map((event) => event.id)).toEqual([earlier.id, sent.id])

    cached = [earlier, row("event_real", 2, { payload: { messageId: "msg_real", clientMessageId: "temp_sent" } })]
    rerender()
    expect(result.current.timeline.events.map((event) => event.id)).toEqual([earlier.id, "event_real"])
  })

  it("shows a published row while a sync apply window holds the persisted rows", async () => {
    const earlier = row("event_earlier", 1)
    const sent = row("temp_sent", 5, { _clientId: "temp_sent", _status: "pending" })
    let cached: CachedEvent[] = [earlier]
    vi.spyOn(streamStoreModule, "useStreamEvents").mockImplementation(() => cached)

    const { result, rerender } = renderHook(
      () => ({ timeline: useEvents(workspaceId, streamId), pending: usePendingMessages() }),
      { wrapper: wrapper() }
    )
    await waitFor(() => expect(result.current.timeline.events.map((event) => event.id)).toEqual([earlier.id]))

    act(() => beginApplyWindow())
    act(() => result.current.pending.publishOptimisticEvent(sent))
    expect(result.current.timeline.events.map((event) => event.id)).toEqual([earlier.id, sent.id])

    cached = [earlier, row("event_real", 2, { payload: { messageId: "msg_real", clientMessageId: "temp_sent" } })]
    rerender()
    expect(result.current.timeline.events.map((event) => event.id)).toEqual([earlier.id, sent.id])

    act(() => endApplyWindow())
    expect(result.current.timeline.events.map((event) => event.id)).toEqual([earlier.id, "event_real"])
  })
})

describe("bounded timeline read from the events hook's window", () => {
  const STREAM = "stream_bounded_events"

  function cachedEvent(sequence: number, streamId = STREAM): CachedEvent {
    return {
      id: `evt_${streamId}_${sequence}`,
      workspaceId: "ws_1",
      streamId,
      sequence: String(sequence),
      _sequenceNum: sequence,
      eventType: "message_created",
      payload: { messageId: `evt_${streamId}_${sequence}`, contentMarkdown: String(sequence) },
      actorId: "usr_1",
      actorType: "user",
      createdAt: new Date(2026, 0, 1, 0, 0, sequence).toISOString(),
      _cachedAt: 1,
    }
  }

  async function seed(count: number, streamId = STREAM) {
    await db.events.bulkPut(Array.from({ length: count }, (_, i) => cachedEvent(i + 1, streamId)))
  }

  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.events.clear()
  })

  it("paginating older widens the prefix and leaves the tail untouched", async () => {
    await seed(400)
    const tailFloor = 301

    const prefixBefore = await loadStreamPrefix("ws_1", STREAM, 200, tailFloor)
    const tailBefore = await loadStreamTail("ws_1", STREAM, tailFloor, null)
    const prefixAfter = await loadStreamPrefix("ws_1", STREAM, 150, tailFloor)
    const tailAfter = await loadStreamTail("ws_1", STREAM, tailFloor, null)

    expect(prefixAfter).toHaveLength(prefixBefore.length + 50)
    expect(tailAfter.map((e) => e.id)).toEqual(tailBefore.map((e) => e.id))
    expect(unionStreamRanges(prefixAfter, tailAfter).map((e) => e._sequenceNum)).toEqual(
      Array.from({ length: 251 }, (_, i) => i + 150)
    )
  })

  it("a thread with two thousand replies renders every reply", async () => {
    await seed(2000)

    const union = unionStreamRanges(
      await loadStreamPrefix("ws_1", STREAM, 1, 1801),
      await loadStreamTail("ws_1", STREAM, 1801, null)
    )

    expect(union).toHaveLength(2000)
    expect(union.map((e) => e._sequenceNum)).toEqual(Array.from({ length: 2000 }, (_, i) => i + 1))
  })
})
