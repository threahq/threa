import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import type { StreamEvent } from "@threahq/types"
import { advanceFrontier, useLastSeenEvent } from "./use-last-seen-event"

describe("advanceFrontier", () => {
  it("does NOT advance when landing at the live bottom with a gap above", () => {
    // Read up to row 4; viewport shows rows 27..30 (the tail). The gap 5..26 is
    // unseen, so the frontier must stay at 4 — opening at the bottom keeps the
    // unread above unread.
    expect(advanceFrontier(4, 27, 30, 5)).toBe(4)
  })

  it("advances to the bottom of the viewport when contiguous with the frontier", () => {
    // Jumped to the first unread (row 5, frontier+1) and it's at the top; advance
    // through what's on screen.
    expect(advanceFrontier(4, 5, 8, 5)).toBe(8)
  })

  it("does not retract when scrolling back up (bottom below the frontier)", () => {
    expect(advanceFrontier(20, 10, 15, 21)).toBe(20)
  })
})

describe("useLastSeenEvent re-scan triggers", () => {
  // The container viewport spans y=0..100; rows carry mutable rects so a test
  // can "grow" the content (an embed loading) between scans.
  let roCallbacks: ResizeObserverCallback[]
  const saved: Record<string, unknown> = {}

  beforeEach(() => {
    roCallbacks = []
    const g = globalThis as Record<string, unknown>
    saved.raf = g.requestAnimationFrame
    saved.caf = g.cancelAnimationFrame
    saved.ro = g.ResizeObserver
    // Run rAF synchronously so a scheduled scan resolves within the act() block.
    // Return 0 (not a truthy id): the hook assigns the return value to its `raf`
    // guard *after* the callback runs here, so a truthy id would wedge the guard
    // and swallow the next schedule().
    g.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0)
      return 0
    }
    g.cancelAnimationFrame = () => {}
    // jsdom has no ResizeObserver; capture the callback so the test can fire it.
    g.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  })

  afterEach(() => {
    const g = globalThis as Record<string, unknown>
    g.requestAnimationFrame = saved.raf
    g.cancelAnimationFrame = saved.caf
    g.ResizeObserver = saved.ro
  })

  function rect(top: number, bottom: number): DOMRect {
    return {
      top,
      bottom,
      left: 0,
      right: 0,
      width: 0,
      height: bottom - top,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect
  }

  function fireResize() {
    act(() => {
      for (const cb of roCallbacks) cb([], {} as ResizeObserver)
    })
  }

  it("advances the frontier to the trailing row when an embed resizes it into view without a scroll", () => {
    // A short stream that fits the viewport fires no scroll event. The last row
    // starts below the fold (its embed hasn't loaded), so the first scan can't
    // reach it; a ResizeObserver-driven re-scan must mark it once it lands.
    const positions: Record<string, { top: number; bottom: number }> = {
      e0: { top: -50, bottom: -10 }, // scrolled above the viewport (already read)
      e1: { top: 10, bottom: 60 }, // visible
      e2: { top: 130, bottom: 180 }, // below the fold — not yet seen
    }

    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }

    const events = [
      { id: "e0", sequence: "0", eventType: "message_created" },
      { id: "e1", sequence: "1", eventType: "message_created" },
      { id: "e2", sequence: "2", eventType: "message_created" },
    ] as unknown as StreamEvent[]
    const scrollContainerRef = { current: container }

    const { result } = renderHook(() =>
      useLastSeenEvent({ scrollContainerRef, events, streamId: "stream_1", lastReadEventId: "e0", enabled: true })
    )

    // First scan: e2 is below the fold, so the frontier stops at e1.
    expect(result.current.lastSeenEventId).toBe("e1")
    expect(result.current.atLastRow).toBe(false)

    // The embed loads and the trailing row resizes into the viewport.
    positions.e2 = { top: 65, bottom: 95 }
    fireResize()

    // The re-scan reaches the last row — the message that was stuck unread.
    expect(result.current.lastSeenEventId).toBe("e2")
    expect(result.current.atLastRow).toBe(true)
  })

  it("marks a message read when only an agent-session card sits between it and the pointer, off-screen", () => {
    // Kristoffer's prod streams, exactly: pointer on his own message, an
    // `agent_session:started` card next, then the bot's reply — which is taller
    // than a phone viewport. Landing inside that reply (deep link or unread
    // marker) leaves the card above the fold, so raw adjacency could never close
    // the run and the message stayed unread while being read.
    const positions: Record<string, { top: number; bottom: number }> = {
      e0: { top: -260, bottom: -210 }, // his message (the read pointer)
      e1: { top: -180, bottom: -140 }, // the session card — above the fold
      e2: { top: -40, bottom: 400 }, // the bot reply, taller than the viewport
    }

    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }

    const events = [
      { id: "e0", sequence: "0", eventType: "message_created" },
      { id: "e1", sequence: "1", eventType: "agent_session:started" },
      { id: "e2", sequence: "2", eventType: "message_created" },
    ] as unknown as StreamEvent[]

    const { result } = renderHook(() =>
      useLastSeenEvent({
        scrollContainerRef: { current: container },
        events,
        streamId: "stream_1",
        lastReadEventId: "e0",
        enabled: true,
      })
    )

    expect(result.current.lastSeenEventId).toBe("e2")
    expect(result.current.atLastRow).toBe(true)
  })

  it("still refuses to skip an unseen MESSAGE above the viewport", () => {
    // The counterpart: same geometry, but the row between pointer and the
    // visible message is a real message. Progressive read must still block —
    // bridging is only ever for chrome.
    const positions: Record<string, { top: number; bottom: number }> = {
      e0: { top: -260, bottom: -210 },
      e1: { top: -180, bottom: -140 }, // an unread message, never on screen
      e2: { top: -40, bottom: 400 },
    }

    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }

    const events = [
      { id: "e0", sequence: "0", eventType: "message_created" },
      { id: "e1", sequence: "1", eventType: "message_created" },
      { id: "e2", sequence: "2", eventType: "message_created" },
    ] as unknown as StreamEvent[]

    const { result } = renderHook(() =>
      useLastSeenEvent({
        scrollContainerRef: { current: container },
        events,
        streamId: "stream_1",
        lastReadEventId: "e0",
        enabled: true,
      })
    )

    expect(result.current.lastSeenEventId).toBeUndefined()
  })

  // Trailing chrome (agent-session terminals, command terminals, reactions)
  // renders NO `[data-event-id]` row, so the last loaded index is unreachable by
  // the frontier and by the viewport's bottom row. Before the gate bridged them,
  // every bot reply left atLastRow/tailVisible pinned false: auto-read went
  // permanently partial and the activity heal (gated on tailVisible) was dead.
  function mountWithRows(
    positions: Record<string, { top: number; bottom: number }>,
    events: StreamEvent[],
    lastReadEventId: string | null
  ) {
    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }
    return renderHook(() =>
      useLastSeenEvent({
        scrollContainerRef: { current: container },
        events,
        streamId: "stream_1",
        lastReadEventId,
        enabled: true,
      })
    )
  }

  it("still reports a partial read when a trailing MESSAGE sits below the viewport", () => {
    // The counterpart to the bridging above: a real message at the tail blocks,
    // so auto-read stays partial and the heal stays off.
    const { result } = mountWithRows(
      {
        e0: { top: -50, bottom: -10 },
        e1: { top: 10, bottom: 60 },
        e2: { top: 130, bottom: 180 }, // below the fold — unread content
      },
      [
        { id: "e0", sequence: "0", eventType: "message_created" },
        { id: "e1", sequence: "1", eventType: "message_created" },
        { id: "e2", sequence: "2", eventType: "message_created" },
      ] as unknown as StreamEvent[],
      "e0"
    )

    expect({
      lastSeenEventId: result.current.lastSeenEventId,
      atLastRow: result.current.atLastRow,
      tailVisible: result.current.tailVisible,
    }).toEqual({ lastSeenEventId: "e1", atLastRow: false, tailVisible: false })
  })

  it("re-arms the scan when the virtualized scroller late-mounts after enabled (scrollContainerEl)", () => {
    // The bug behind the stuck-unread divider: the virtualized timeline flips
    // `enabled` true BEFORE virtua mounts its scroller (a ref callback). The
    // attach effect must re-run when the element finally mounts — a ref change
    // alone never re-runs an effect, so a viewport-fitting stream (no scroll to
    // re-trigger a scan) would leave its frontier stuck and the divider red.
    const positions: Record<string, { top: number; bottom: number }> = {
      e0: { top: -50, bottom: -10 }, // already read, scrolled above
      e1: { top: 10, bottom: 55 }, // visible
      e2: { top: 60, bottom: 95 }, // visible (short stream fits the viewport)
    }

    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }

    const events = [
      { id: "e0", sequence: "0", eventType: "message_created" },
      { id: "e1", sequence: "1", eventType: "message_created" },
      { id: "e2", sequence: "2", eventType: "message_created" },
    ] as unknown as StreamEvent[]
    // The ref starts null (scroller not mounted) and is populated by virtua's ref
    // callback when it mounts — mirrored here by mutating `.current`.
    const scrollContainerRef: { current: HTMLElement | null } = { current: null }

    const { result, rerender } = renderHook(
      ({ el }) =>
        useLastSeenEvent({
          scrollContainerRef,
          scrollContainerEl: el,
          events,
          streamId: "stream_1",
          lastReadEventId: "e0",
          enabled: true,
        }),
      { initialProps: { el: null as HTMLElement | null } }
    )

    // Scroller not mounted yet → nothing to scan, frontier can't advance.
    expect(result.current.lastSeenEventId).toBeUndefined()

    // Virtua mounts the scroller: the ref goes live AND the element surfaces as
    // reactive state. The element dep is what re-runs the attach effect; mutating
    // the ref alone (no element change) would not, which is the original bug.
    act(() => {
      scrollContainerRef.current = container
      rerender({ el: container })
    })

    // Re-armed: the frontier advances to the trailing visible row, so auto-read
    // can fire and the divider clears.
    expect(result.current.lastSeenEventId).toBe("e2")
    expect(result.current.atLastRow).toBe(true)
  })

  it("does not re-read a still-visible row when the read pointer moves backward (mark-as-unread), until a scroll", () => {
    // A short, fully-read stream: every row is on screen and the pointer is at
    // the tail (e3). Marking e2 unread moves the pointer back to e1 while e2 is
    // still visible — the frontier must NOT auto-advance back to the tail (which
    // would let auto-mark immediately re-read it). A real scroll resumes it.
    const positions: Record<string, { top: number; bottom: number }> = {
      e0: { top: 5, bottom: 30 },
      e1: { top: 30, bottom: 55 },
      e2: { top: 55, bottom: 80 },
      e3: { top: 80, bottom: 98 },
    }

    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }

    const events = [
      { id: "e0", sequence: "0", eventType: "message_created" },
      { id: "e1", sequence: "1", eventType: "message_created" },
      { id: "e2", sequence: "2", eventType: "message_created" },
      { id: "e3", sequence: "3", eventType: "message_created" },
    ] as unknown as StreamEvent[]
    const scrollContainerRef = { current: container }

    const { result, rerender } = renderHook(
      ({ lastReadEventId }) =>
        useLastSeenEvent({ scrollContainerRef, events, streamId: "stream_1", lastReadEventId, enabled: true }),
      { initialProps: { lastReadEventId: "e3" as string | null } }
    )

    // Fully read: pointer at the tail, nothing to emit.
    expect(result.current.lastSeenEventId).toBeUndefined()
    expect(result.current.atLastRow).toBe(true)

    // Mark e2 unread → the pointer lands on e1.
    act(() => rerender({ lastReadEventId: "e1" }))

    // The frontier is pinned at e1; e3 must NOT be emitted as seen even though it
    // is still on screen, so auto-mark won't undo the unread.
    expect(result.current.lastSeenEventId).toBeUndefined()
    expect(result.current.atLastRow).toBe(false)

    // A genuine user scroll lifts the pin and normal advancement resumes.
    act(() => {
      container.dispatchEvent(new Event("scroll"))
    })
    expect(result.current.lastSeenEventId).toBe("e3")
    expect(result.current.atLastRow).toBe(true)
  })

  it("rolls lastSeenEventId back to undefined when the read pointer retreats (mark-as-unread)", () => {
    // The core auto-mark bug: lastSeenEventId used to be a forward-only latch, so
    // after a backward pointer move it stayed at the old high value and auto-mark
    // re-fired it, undoing the mark-as-unread. It must roll back to undefined when
    // the pointer is pulled to/below the frontier.
    const positions: Record<string, { top: number; bottom: number }> = {
      e0: { top: 5, bottom: 23 },
      e1: { top: 23, bottom: 41 },
      e2: { top: 41, bottom: 59 },
      e3: { top: 59, bottom: 77 },
      e4: { top: 77, bottom: 95 },
    }

    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }

    const events = [
      { id: "e0", sequence: "0", eventType: "message_created" },
      { id: "e1", sequence: "1", eventType: "message_created" },
      { id: "e2", sequence: "2", eventType: "message_created" },
      { id: "e3", sequence: "3", eventType: "message_created" },
      { id: "e4", sequence: "4", eventType: "message_created" },
    ] as unknown as StreamEvent[]
    const scrollContainerRef = { current: container }

    const { result, rerender } = renderHook(
      ({ lastReadEventId }) =>
        useLastSeenEvent({ scrollContainerRef, events, streamId: "stream_1", lastReadEventId, enabled: true }),
      { initialProps: { lastReadEventId: "e2" as string | null } }
    )

    // Frontier runs ahead of the pointer (e2) to the last visible row.
    expect(result.current.lastSeenEventId).toBe("e4")

    // Mark-as-unread retreats the pointer to e0. lastSeenEventId must NOT stay at
    // "e4" (which auto-mark would re-fire) — it rolls back to undefined.
    act(() => rerender({ lastReadEventId: "e0" }))
    expect(result.current.lastSeenEventId).toBeUndefined()
  })

  it("never lets a relocated aside anchor row drive the frontier — at the viewport bottom or top", () => {
    // Sequence order: e1..e5 then the aside row (created last, anchored on e2).
    // `attachAsideAnchors` renders it right after e2, so by index it is the
    // newest row while on screen it sits among the oldest.
    const events = [
      { id: "e1", sequence: "1", eventType: "message_created" },
      { id: "e2", sequence: "2", eventType: "message_created" },
      { id: "e3", sequence: "3", eventType: "message_created" },
      { id: "e4", sequence: "4", eventType: "message_created" },
      { id: "e5", sequence: "5", eventType: "message_created" },
      { id: "aside", sequence: "6", eventType: "aside:anchored" },
    ] as unknown as StreamEvent[]
    const mount = (positions: Record<string, { top: number; bottom: number }>, lastReadEventId: string) => {
      const container = document.createElement("div")
      container.getBoundingClientRect = () => rect(0, 100)
      for (const id of ["e1", "e2", "aside", "e3", "e4", "e5"]) {
        const row = document.createElement("div")
        row.setAttribute("data-event-id", id)
        row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
        container.appendChild(row)
      }
      return renderHook(() =>
        useLastSeenEvent({
          scrollContainerRef: { current: container },
          events,
          streamId: "s",
          lastReadEventId,
          enabled: true,
        })
      )
    }

    // Bottom: e2 and the aside row fill the viewport; e3..e5 are below the fold.
    // The aside's index (5) must not become the frontier — e3/e4 were never seen.
    const bottom = mount(
      {
        e1: { top: -50, bottom: -10 },
        e2: { top: 0, bottom: 50 },
        aside: { top: 50, bottom: 70 },
        e3: { top: 110, bottom: 150 },
        e4: { top: 160, bottom: 200 },
        e5: { top: 210, bottom: 250 },
      },
      "e1"
    )
    expect(bottom.result.current.lastSeenEventId).toBe("e2")
    expect(bottom.result.current.atLastRow).toBe(false)

    // Top: the aside row is the topmost visible row above e3/e4, pointer at e2.
    // Its index would read as a gap; skipping it keeps the run contiguous.
    const top = mount(
      {
        e1: { top: -100, bottom: -60 },
        e2: { top: -50, bottom: -10 },
        aside: { top: 0, bottom: 20 },
        e3: { top: 20, bottom: 60 },
        e4: { top: 60, bottom: 100 },
        e5: { top: 110, bottom: 150 },
      },
      "e2"
    )
    expect(top.result.current.lastSeenEventId).toBe("e4")
    expect(top.result.current.unreadAboveViewport).toBe(false)
  })

  it("does not emit a mark target while the read pointer sits outside the loaded window", () => {
    // Mark-as-unread on the oldest loaded row moves the pointer to a message below
    // the loaded window, so it is unresolvable in `events`. Emitting the stale
    // frontier would re-mark it read and undo the unread.
    const positions: Record<string, { top: number; bottom: number }> = {
      e0: { top: 5, bottom: 23 },
      e1: { top: 23, bottom: 41 },
      e2: { top: 41, bottom: 59 },
      e3: { top: 59, bottom: 77 },
      e4: { top: 77, bottom: 95 },
    }

    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }

    const events = [
      { id: "e0", sequence: "0", eventType: "message_created" },
      { id: "e1", sequence: "1", eventType: "message_created" },
      { id: "e2", sequence: "2", eventType: "message_created" },
      { id: "e3", sequence: "3", eventType: "message_created" },
      { id: "e4", sequence: "4", eventType: "message_created" },
    ] as unknown as StreamEvent[]
    const scrollContainerRef = { current: container }

    const { result, rerender } = renderHook(
      ({ lastReadEventId }) =>
        useLastSeenEvent({ scrollContainerRef, events, streamId: "stream_1", lastReadEventId, enabled: true }),
      { initialProps: { lastReadEventId: "e0" as string | null } }
    )

    expect(result.current.lastSeenEventId).toBe("e4")

    // Pointer moves to a message older than the loaded window (id not in events).
    act(() => rerender({ lastReadEventId: "older_than_window" }))
    expect(result.current.lastSeenEventId).toBeUndefined()
  })

  // The pointer's event is often not in the window: a thread's watermark is born
  // on its hidden member_added event, and the cache may lack the row the
  // watermark names. Resolution goes by sequence so the same rule holds on every
  // surface; an id miss must never read as "unknowable".
  function mountWindow(positions: Record<string, { top: number; bottom: number }>): HTMLDivElement {
    const container = document.createElement("div")
    container.getBoundingClientRect = () => rect(0, 100)
    for (const id of Object.keys(positions)) {
      const row = document.createElement("div")
      row.setAttribute("data-event-id", id)
      row.getBoundingClientRect = () => rect(positions[id].top, positions[id].bottom)
      container.appendChild(row)
    }
    return container
  }
  const seqEvents = (seqs: number[]) =>
    seqs.map((n) => ({ id: `e${n}`, sequence: String(n), eventType: "message_created" })) as unknown as StreamEvent[]

  it("resolves a pointer whose event is missing from a head-loaded window by sequence (born-read hidden member_added)", () => {
    const container = mountWindow({
      e2: { top: 5, bottom: 35 },
      e3: { top: 35, bottom: 65 },
      e4: { top: 65, bottom: 95 },
    })
    const scrollContainerRef = { current: container }

    const { result } = renderHook(() =>
      useLastSeenEvent({
        scrollContainerRef,
        events: seqEvents([2, 3, 4]),
        streamId: "stream_1",
        lastReadEventId: "e_member_added",
        lastReadSequence: 1n,
        hasOlderEvents: false,
        enabled: true,
      })
    )

    expect(result.current.lastSeenEventId).toBe("e4")
    expect(result.current.atLastRow).toBe(true)
  })

  it("resolves a pointer between loaded rows to the last row at or below it", () => {
    // e2 is scrolled off the top; the viewport starts at e4. With the pointer
    // resolved to e2 the viewport is contiguous with it and reads through to e6.
    // Resolved to "nothing read" instead, e2 would be an unseen gap and nothing
    // would be emitted.
    const container = mountWindow({
      e2: { top: -40, bottom: -10 },
      e4: { top: 5, bottom: 50 },
      e6: { top: 50, bottom: 95 },
    })
    const scrollContainerRef = { current: container }

    const { result } = renderHook(() =>
      useLastSeenEvent({
        scrollContainerRef,
        events: seqEvents([2, 4, 6]),
        streamId: "stream_1",
        lastReadEventId: "e_hidden_3",
        lastReadSequence: 3n,
        hasOlderEvents: false,
        enabled: true,
      })
    )

    expect(result.current.lastSeenEventId).toBe("e6")
  })

  it("keeps a pointer below a window with older pages unloaded unknowable", () => {
    const container = mountWindow({
      e2: { top: 5, bottom: 35 },
      e3: { top: 35, bottom: 65 },
      e4: { top: 65, bottom: 95 },
    })
    const scrollContainerRef = { current: container }

    const { result } = renderHook(() =>
      useLastSeenEvent({
        scrollContainerRef,
        events: seqEvents([2, 3, 4]),
        streamId: "stream_1",
        lastReadEventId: "e_below_window",
        lastReadSequence: 1n,
        hasOlderEvents: true,
        enabled: true,
      })
    )

    expect(result.current.lastSeenEventId).toBeUndefined()
  })

  describe("sweep-linking and pointer moves", () => {
    const ids = ["e0", "e1", "e2", "e3", "e4", "e5", "e6", "e7"]
    function mountScrolledTo(visible: [string, string]) {
      const positions: Record<string, { top: number; bottom: number }> = {}
      const place = (pair: [string, string]) => {
        const start = ids.indexOf(pair[0])
        for (let i = 0; i < ids.length; i++) {
          const top = (i - start) * 50
          positions[ids[i]] = { top, bottom: top + 50 }
        }
      }
      place(visible)
      const container = mountWindow(positions)
      const scrollTo = (pair: [string, string]) => {
        place(pair)
        act(() => {
          container.dispatchEvent(new Event("scroll"))
        })
      }
      return { container, scrollTo }
    }

    it("should advance through a fling when two scans within SWEEP_LINK_MS jump past a viewport, but not across a programmatic scroll or from a landing origin", () => {
      const fling = mountScrolledTo(["e1", "e2"])
      const flung = renderHook(() =>
        useLastSeenEvent({
          scrollContainerRef: { current: fling.container },
          events: seqEvents([0, 1, 2, 3, 4, 5, 6, 7]),
          streamId: "stream_1",
          lastReadEventId: "e0",
          enabled: true,
          programmaticScrollAtRef: { current: 0 },
        })
      )
      fling.scrollTo(["e5", "e6"])

      const jump = mountScrolledTo(["e1", "e2"])
      const programmaticScrollAtRef = { current: 0 }
      const jumped = renderHook(() =>
        useLastSeenEvent({
          scrollContainerRef: { current: jump.container },
          events: seqEvents([0, 1, 2, 3, 4, 5, 6, 7]),
          streamId: "stream_1",
          lastReadEventId: "e0",
          enabled: true,
          programmaticScrollAtRef,
        })
      )
      programmaticScrollAtRef.current = performance.now()
      jump.scrollTo(["e5", "e6"])

      const landing = mountScrolledTo(["e5", "e6"])
      const landed = renderHook(() =>
        useLastSeenEvent({
          scrollContainerRef: { current: landing.container },
          events: seqEvents([0, 1, 2, 3, 4, 5, 6, 7]),
          streamId: "stream_1",
          lastReadEventId: "e0",
          enabled: true,
          sweepOriginRef: { current: "e1" },
        })
      )

      const rearm = mountScrolledTo(["e1", "e2"])
      const rearmed = renderHook(
        ({ enabled }) =>
          useLastSeenEvent({
            scrollContainerRef: { current: rearm.container },
            events: seqEvents([0, 1, 2, 3, 4, 5, 6, 7]),
            streamId: "stream_1",
            lastReadEventId: "e0",
            enabled,
          }),
        { initialProps: { enabled: true } }
      )
      act(() => rearmed.rerender({ enabled: false }))
      rearm.scrollTo(["e5", "e6"])
      act(() => rearmed.rerender({ enabled: true }))

      expect({
        fling: flung.result.current.lastSeenEventId,
        programmaticJump: jumped.result.current.lastSeenEventId,
        landingOrigin: landed.result.current.lastSeenEventId,
        acrossDisabledWindow: rearmed.result.current.lastSeenEventId,
      }).toEqual({ fling: "e6", programmaticJump: "e2", landingOrigin: "e6", acrossDisabledWindow: "e2" })
    })

    it("should keep advancing when the pointer catches up forward below the frontier, and lift the pin when a retreat is followed by a forward move", () => {
      const catchUp = mountScrolledTo(["e0", "e1"])
      const caught = renderHook(
        ({ lastReadEventId }) =>
          useLastSeenEvent({
            scrollContainerRef: { current: catchUp.container },
            events: seqEvents([0, 1, 2]),
            streamId: "stream_1",
            lastReadEventId,
            enabled: true,
          }),
        { initialProps: { lastReadEventId: null as string | null } }
      )
      catchUp.scrollTo(["e1", "e2"])
      const frontierBeforeCatchUp = caught.result.current.lastSeenEventId
      act(() => caught.rerender({ lastReadEventId: "e1" }))

      const flap = mountWindow({
        e0: { top: 5, bottom: 30 },
        e1: { top: 30, bottom: 55 },
        e2: { top: 55, bottom: 80 },
        e3: { top: 80, bottom: 98 },
      })
      const flapped = renderHook(
        ({ lastReadEventId }) =>
          useLastSeenEvent({
            scrollContainerRef: { current: flap },
            events: seqEvents([0, 1, 2, 3]),
            streamId: "stream_1",
            lastReadEventId,
            enabled: true,
          }),
        { initialProps: { lastReadEventId: "e3" as string | null } }
      )
      act(() => flapped.rerender({ lastReadEventId: "e1" }))
      const whilePinned = flapped.result.current.lastSeenEventId
      act(() => flapped.rerender({ lastReadEventId: "e2" }))

      expect({
        frontierBeforeCatchUp,
        afterForwardCatchUp: caught.result.current.lastSeenEventId,
        whilePinned,
        afterFlapForward: flapped.result.current.lastSeenEventId,
      }).toEqual({
        frontierBeforeCatchUp: "e2",
        afterForwardCatchUp: "e2",
        whilePinned: undefined,
        afterFlapForward: "e3",
      })
    })
  })
})
