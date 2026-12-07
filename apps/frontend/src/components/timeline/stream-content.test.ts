import { afterEach, describe, it, expect, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import {
  classifyDeepLinkScrollTick,
  shouldStartHighlightClear,
  shouldHoldForDeepLink,
  useConversationListHold,
  CONVERSATION_LIST_HOLD_MAX_MS,
  canActOnDeepLinkNavigation,
  computeScrollEdges,
  shouldPrefetchOlderHistory,
  shouldRunEdgePagination,
  resolveDateJumpAnchor,
  resolveStreamLanding,
  isChromeStripCollapsed,
  isTypingChromeHidden,
  isThreadConfirmedEmpty,
  holdsOnlyThreadHiddenEvents,
} from "./stream-content"
import { localStartOfDayMs } from "@/lib/dates"

const DEADLINE = 4000

describe("classifyDeepLinkScrollTick", () => {
  it("keeps the loop active while the target is unchanged, unhandled, and within the deadline", () => {
    // This is the regression guard: the old one-shot driver gave up after a
    // single frame. The convergent driver must report "active" every tick
    // until scrollToMessage engages, so an early frame where the scroller is
    // not attached yet does NOT permanently abandon the deep-link.
    for (const elapsedMs of [0, 16, 250, 1000, 3999]) {
      expect(
        classifyDeepLinkScrollTick({
          pendingTarget: "msg_1",
          target: "msg_1",
          userInteractedAt: 0,
          elapsedMs,
          deadlineMs: DEADLINE,
        })
      ).toBe("active")
    }
  })

  it("stops as superseded when the pending target changed (new nav / stream switch / jump failure)", () => {
    expect(
      classifyDeepLinkScrollTick({
        pendingTarget: "msg_2",
        target: "msg_1",
        userInteractedAt: 0,
        elapsedMs: 0,
        deadlineMs: DEADLINE,
      })
    ).toBe("superseded")

    expect(
      classifyDeepLinkScrollTick({
        pendingTarget: null,
        target: "msg_1",
        userInteractedAt: 0,
        elapsedMs: 0,
        deadlineMs: DEADLINE,
      })
    ).toBe("superseded")
  })

  it("stops as user-abort once a genuine gesture has stamped userInteractedAt", () => {
    expect(
      classifyDeepLinkScrollTick({
        pendingTarget: "msg_1",
        target: "msg_1",
        userInteractedAt: 123.45,
        elapsedMs: 50,
        deadlineMs: DEADLINE,
      })
    ).toBe("user-abort")
  })

  it("stops as deadline once the bound elapses without the target ever becoming placeable", () => {
    expect(
      classifyDeepLinkScrollTick({
        pendingTarget: "msg_1",
        target: "msg_1",
        userInteractedAt: 0,
        elapsedMs: DEADLINE,
        deadlineMs: DEADLINE,
      })
    ).toBe("deadline")

    expect(
      classifyDeepLinkScrollTick({
        pendingTarget: "msg_1",
        target: "msg_1",
        userInteractedAt: 0,
        elapsedMs: DEADLINE + 1000,
        deadlineMs: DEADLINE,
      })
    ).toBe("deadline")
  })

  it("prioritises superseded over user-abort and deadline so a stale loop never touches a new target", () => {
    expect(
      classifyDeepLinkScrollTick({
        pendingTarget: "msg_2",
        target: "msg_1",
        userInteractedAt: 999,
        elapsedMs: DEADLINE + 1,
        deadlineMs: DEADLINE,
      })
    ).toBe("superseded")
  })

  it("prioritises user-abort over deadline so a user scroll wins even at the bound", () => {
    expect(
      classifyDeepLinkScrollTick({
        pendingTarget: "msg_1",
        target: "msg_1",
        userInteractedAt: 1,
        elapsedMs: DEADLINE + 1,
        deadlineMs: DEADLINE,
      })
    ).toBe("user-abort")
  })
})

describe("shouldStartHighlightClear", () => {
  it("never starts the countdown without a highlight target", () => {
    for (const highlightMessageId of [null, undefined, ""] as const) {
      expect(
        shouldStartHighlightClear({
          highlightMessageId,
          deepLinkTargetLoaded: true,
          deepLinkGaveUp: true,
        })
      ).toBe(false)
    }
  })

  it("holds the param while a slow (cold push-notification) jump is still loading", () => {
    // This is the regression guard: the old timer fired 3s from mount, so a
    // cold boot whose jump window loads after that window cleared `?m=` before
    // <Virtuoso> mounted, dropping the anchor and dumping the user at the top.
    // The countdown must NOT start until the target is in the loaded window.
    expect(
      shouldStartHighlightClear({
        highlightMessageId: "msg_1",
        deepLinkTargetLoaded: false,
        deepLinkGaveUp: false,
      })
    ).toBe(false)
  })

  it("starts the countdown once the deep-link target is in the loaded window", () => {
    expect(
      shouldStartHighlightClear({
        highlightMessageId: "msg_1",
        deepLinkTargetLoaded: true,
        deepLinkGaveUp: false,
      })
    ).toBe(true)
  })

  it("starts the countdown once the jump conclusively fails so the param can't hang", () => {
    expect(
      shouldStartHighlightClear({
        highlightMessageId: "msg_1",
        deepLinkTargetLoaded: false,
        deepLinkGaveUp: true,
      })
    ).toBe(true)
  })
})

describe("shouldHoldForDeepLink", () => {
  const base = {
    highlightMessageId: "msg_1" as string | null,
    deepLinkTargetLoaded: false,
    deepLinkGaveUp: false,
    holdExpired: false,
    isLoading: false,
    isConfirmedEmpty: false,
    hasEvents: true,
  }

  it("holds while the target is being fetched into the window", () => {
    expect(shouldHoldForDeepLink(base)).toBe(true)
  })

  it("releases when the hold expires so a slow jump shows the cached window instead of a skeleton", () => {
    // The regression guard for the bound: a cold push-open whose events-around
    // fetch is slow must not sit on a skeleton indefinitely — past
    // DEEP_LINK_HOLD_MAX_MS the cached timeline paints and the jump snaps to
    // the target when it lands.
    expect(shouldHoldForDeepLink({ ...base, holdExpired: true })).toBe(false)
  })

  it("releases when the target lands in the loaded window", () => {
    expect(shouldHoldForDeepLink({ ...base, deepLinkTargetLoaded: true })).toBe(false)
  })

  it("releases when the jump conclusively fails", () => {
    expect(shouldHoldForDeepLink({ ...base, deepLinkGaveUp: true })).toBe(false)
  })

  it("never holds without a highlight target", () => {
    expect(shouldHoldForDeepLink({ ...base, highlightMessageId: null })).toBe(false)
  })

  it("defers to the loading skeleton and empty states while the window itself is unresolved", () => {
    expect(shouldHoldForDeepLink({ ...base, isLoading: true })).toBe(false)
    expect(shouldHoldForDeepLink({ ...base, isConfirmedEmpty: true })).toBe(false)
    expect(shouldHoldForDeepLink({ ...base, hasEvents: false })).toBe(false)
  })
})

describe("useConversationListHold", () => {
  const pending = { streamId: "stream_1", enabled: true, streamKnown: true, listPending: true, eventsLoading: false }
  const renderHold = (initial: typeof pending) =>
    renderHook((args: typeof pending) => useConversationListHold(args), { initialProps: initial })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("should hold the first paint until the conversation list is in", () => {
    const hold = renderHold(pending)
    expect(hold.result.current).toBe(true)

    hold.rerender({ ...pending, listPending: false })
    expect(hold.result.current).toBe(false)
  })

  it("should hold while the stream, and so which list applies, is still unknown", () => {
    const hold = renderHold({ ...pending, streamKnown: false, listPending: false })
    expect(hold.result.current).toBe(true)
  })

  it("should stop holding a second after the events are in, however slow the list is", () => {
    vi.useFakeTimers()
    const hold = renderHold({ ...pending, eventsLoading: true })
    act(() => vi.advanceTimersByTime(CONVERSATION_LIST_HOLD_MAX_MS * 5))
    expect(hold.result.current).toBe(true)

    hold.rerender(pending)
    act(() => vi.advanceTimersByTime(CONVERSATION_LIST_HOLD_MAX_MS - 1))
    expect(hold.result.current).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(hold.result.current).toBe(false)
  })

  it("should stay released when the list goes pending again on the same stream", () => {
    const hold = renderHold({ ...pending, listPending: false })
    expect(hold.result.current).toBe(false)

    hold.rerender(pending)
    expect(hold.result.current).toBe(false)
  })

  it("should hold again for the next stream after the wait ran out on this one", () => {
    vi.useFakeTimers()
    const hold = renderHold(pending)
    act(() => vi.advanceTimersByTime(CONVERSATION_LIST_HOLD_MAX_MS))
    expect(hold.result.current).toBe(false)

    hold.rerender({ ...pending, streamId: "stream_2" })
    expect(hold.result.current).toBe(true)
  })

  it("should never hold a draft or a stream that failed to load", () => {
    const hold = renderHold({ ...pending, enabled: false })
    expect(hold.result.current).toBe(false)
  })
})

describe("canActOnDeepLinkNavigation", () => {
  const base = { highlightMessageId: "msg_1", isLoading: false, isDraft: false, hasEvents: true }

  it("acts once the event window has hydrated", () => {
    expect(canActOnDeepLinkNavigation(base)).toBe(true)
  })

  it("does not act without a highlight target", () => {
    for (const highlightMessageId of [null, undefined, ""] as const) {
      expect(canActOnDeepLinkNavigation({ ...base, highlightMessageId })).toBe(false)
    }
  })

  it("does not act while loading or on a draft stream", () => {
    expect(canActOnDeepLinkNavigation({ ...base, isLoading: true })).toBe(false)
    expect(canActOnDeepLinkNavigation({ ...base, isDraft: true })).toBe(false)
  })

  it("defers while the window is still empty (regression: out-of-window target stuck behind holdForDeepLink)", () => {
    // On a cold deep-link `isLoading` can read false before the IDB live-query
    // resolves. Claiming the navigation then — with no window to scroll within
    // or jump from — stamped the once-per-key guard and blocked the retry once
    // events arrived, leaving an out-of-window target blank forever. The effect
    // must stay re-armed until there is a window to act on.
    expect(canActOnDeepLinkNavigation({ ...base, hasEvents: false })).toBe(false)
  })
})

describe("computeScrollEdges", () => {
  // Model a scroller: 5000px of content in an 800px viewport, lead 1500px.
  const SCROLL_HEIGHT = 5000
  const CLIENT_HEIGHT = 800
  const PREFETCH = 1500

  it("stays idle while scrolled into the middle of the loaded window", () => {
    expect(
      computeScrollEdges({
        scrollTop: 2500,
        scrollHeight: SCROLL_HEIGHT,
        clientHeight: CLIENT_HEIGHT,
        prefetchPx: PREFETCH,
      })
    ).toEqual({ reachedStart: false, reachedEnd: false })
  })

  it("leads the older fetch by prefetchPx — fires before the top is reached", () => {
    // Regression guard for the "loading older messages" thrash: the older page
    // must start loading while ~1500px still remain above the viewport, not only
    // when scrollTop hits 0.
    expect(
      computeScrollEdges({
        scrollTop: PREFETCH,
        scrollHeight: SCROLL_HEIGHT,
        clientHeight: CLIENT_HEIGHT,
        prefetchPx: PREFETCH,
      })
    ).toEqual({ reachedStart: true, reachedEnd: false })
  })

  it("does not fire the older fetch while still beyond the lead distance", () => {
    expect(
      computeScrollEdges({
        scrollTop: PREFETCH + 1,
        scrollHeight: SCROLL_HEIGHT,
        clientHeight: CLIENT_HEIGHT,
        prefetchPx: PREFETCH,
      }).reachedStart
    ).toBe(false)
  })

  it("leads the newer fetch by prefetchPx near the bottom of the loaded window", () => {
    // distanceFromBottom = 5000 - scrollTop - 800. At scrollTop 2700 that's
    // 1500 == lead, so the newer fetch fires.
    expect(
      computeScrollEdges({
        scrollTop: 2700,
        scrollHeight: SCROLL_HEIGHT,
        clientHeight: CLIENT_HEIGHT,
        prefetchPx: PREFETCH,
      })
    ).toEqual({ reachedStart: false, reachedEnd: true })
  })
})

describe("shouldPrefetchOlderHistory", () => {
  const base = { followingLiveTail: false, scrollerScrollable: true, hasOlderEvents: true, isFetchingOlder: false }

  it("does not prefetch while parked at the live tail of a scrollable viewport", () => {
    // Regression guard: on load the viewport sits at the tail and the whole
    // loaded window can fit inside the overscan, so reachedStart fires with no
    // user scroll. Prefetching there prepends history above a scrolled anchor
    // and jumps the scroll on load — the cascade this gate exists to prevent.
    expect(shouldPrefetchOlderHistory({ ...base, followingLiveTail: true, scrollerScrollable: true })).toBe(false)
  })

  it("still pages in history at the tail when the window fits the viewport (not scrollable)", () => {
    // The user can't scroll off the tail to unlock pagination, and a non-
    // scrollable prepend is bottom-pinned and jump-free — so it must load.
    expect(shouldPrefetchOlderHistory({ ...base, followingLiveTail: true, scrollerScrollable: false })).toBe(true)
  })

  it("prefetches once scrolled off the tail with older events not already loading", () => {
    expect(shouldPrefetchOlderHistory({ ...base, followingLiveTail: false })).toBe(true)
  })

  it("does not prefetch when there is no older history", () => {
    expect(shouldPrefetchOlderHistory({ ...base, hasOlderEvents: false })).toBe(false)
  })

  it("does not stack a second fetch while one is already in flight", () => {
    expect(shouldPrefetchOlderHistory({ ...base, isFetchingOlder: true })).toBe(false)
  })
})

describe("shouldRunEdgePagination", () => {
  it("blocks edge prefetch while a programmatic jump is still refining", () => {
    expect(shouldRunEdgePagination({ scrollRefineActive: true, isJumpMode: false, userInteractedAt: 0 })).toBe(false)
  })

  it("blocks automatic edge prefetch after landing in a jump window before user scroll", () => {
    expect(shouldRunEdgePagination({ scrollRefineActive: false, isJumpMode: true, userInteractedAt: 0 })).toBe(false)
  })

  it("allows edge prefetch in jump mode after a genuine user scroll", () => {
    expect(shouldRunEdgePagination({ scrollRefineActive: false, isJumpMode: true, userInteractedAt: 123 })).toBe(true)
  })

  it("allows normal edge prefetch outside jump mode", () => {
    expect(shouldRunEdgePagination({ scrollRefineActive: false, isJumpMode: false, userInteractedAt: 0 })).toBe(true)
  })
})

describe("resolveDateJumpAnchor", () => {
  // Build a message event whose local day is `daysFromTarget` away from a fixed
  // reference day, using mid-day timestamps so timezone never straddles a day
  // boundary. The target day is the reference day itself.
  const REF = new Date(2026, 0, 15, 12, 0, 0) // Jan 15 2026, noon local
  const targetDayMs = localStartOfDayMs(REF)
  const dayMs = 24 * 60 * 60 * 1000
  const msg = (id: string, daysFromTarget: number) => ({
    eventType: "message_created" as const,
    createdAt: new Date(targetDayMs + daysFromTarget * dayMs + 12 * 60 * 60 * 1000).toISOString(),
    payload: { messageId: id },
  })

  it("scrolls directly when a loaded message sits strictly before the target day", () => {
    // Window straddles the day: Jan 14 is before, Jan 15/16 are on-or-after, so
    // the first on-or-after match is the genuine anchor.
    const events = [msg("m_before", -1), msg("m_anchor", 0), msg("m_after", 1)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBe("m_anchor")
  })

  it("fetches when every loaded message is newer than the target and older history exists", () => {
    // The regression: parked at the live tail (all messages on/after the target),
    // a find-first match would return the oldest loaded row. Must fetch instead.
    const events = [msg("m_oldest_loaded", 5), msg("m_mid", 6), msg("m_newest", 7)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBeNull()
  })

  it("scrolls to the first message when the window is the start of the stream (no older history)", () => {
    // No older events to fetch — the first loaded message IS the earliest
    // on-or-after the target, even though nothing precedes it in the window.
    const events = [msg("m_first", 2), msg("m_next", 3)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: false, hasNewerEvents: false })).toBe("m_first")
  })

  it("fetches when no loaded message lands on or after the target day and newer history exists", () => {
    // Jumping forward of a jump-mode window (scrolled up in old history, then
    // picked today): the nearest message lives above the window, so fetch.
    const events = [msg("m_a", -10), msg("m_b", -9)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: true })).toBeNull()
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: false, hasNewerEvents: true })).toBeNull()
  })

  it("lands on the latest message when the target day is past the live tail", () => {
    // Picking today when the last message was days ago: the newest loaded
    // message is the closest one to the target.
    const events = [msg("m_a", -10), msg("m_latest", -3)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBe("m_latest")
  })

  it("ignores non-message events when locating the anchor", () => {
    const events = [
      { eventType: "member_joined" as const, createdAt: new Date(targetDayMs - 5 * dayMs).toISOString(), payload: {} },
      msg("m_before", -1),
      {
        eventType: "member_added" as const,
        createdAt: new Date(targetDayMs + 12 * 60 * 60 * 1000).toISOString(),
        payload: {},
      },
      msg("m_anchor", 0),
    ]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBe("m_anchor")
  })

  it("treats companion responses as anchors", () => {
    const events = [
      msg("m_before", -1),
      {
        eventType: "companion_response" as const,
        createdAt: new Date(targetDayMs + 12 * 60 * 60 * 1000).toISOString(),
        payload: { messageId: "m_companion" },
      },
    ]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBe(
      "m_companion"
    )
  })

  it("fetches when the in-window match carries no messageId in its payload", () => {
    const events = [
      msg("m_before", -1),
      { eventType: "message_created" as const, createdAt: REF.toISOString(), payload: {} },
    ]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBeNull()
  })
})

describe("isChromeStripCollapsed", () => {
  it("collapses when the strip above the composer drops under the minimum", () => {
    // Mobile keyboard open + tall draft: 360px scroller minus a 230px composer
    // leaves ~2 rows — pills would cover most of it.
    expect(isChromeStripCollapsed(360, 230)).toBe(true)
    // One-line composer with the keyboard open keeps the chrome.
    expect(isChromeStripCollapsed(400, 90)).toBe(false)
    // Desktop never collapses.
    expect(isChromeStripCollapsed(900, 144)).toBe(false)
  })

  it("uses the strip (scroller minus composer), not the raw scroller height", () => {
    expect(isChromeStripCollapsed(800, 700)).toBe(true)
    expect(isChromeStripCollapsed(800, 0)).toBe(false)
  })
})

describe("isTypingChromeHidden", () => {
  it("hides date and jump chrome throughout focused mobile typing", () => {
    expect(isTypingChromeHidden(false, true)).toBe(true)
    expect(isTypingChromeHidden(true, false)).toBe(true)
    expect(isTypingChromeHidden(false, false)).toBe(false)
  })
})

describe("resolveStreamLanding", () => {
  const anchor = { targetId: "msg_9", offsetPx: -12 }
  const base = {
    hasDeepLink: false,
    isJumpMode: false,
    userInteractedAt: 0,
    isLoading: false,
    hasItems: true,
    isPushNavigation: false,
    anchor,
    anchorInWindow: true,
    unreadOpenPosition: "marker" as const,
    readStateResolved: true,
    dividerEventId: "event_5" as string | undefined,
  }

  it("restore outranks marker: a continuation open with a live anchor lands on the anchor even with unreads waiting", () => {
    expect(resolveStreamLanding(base)).toEqual({ kind: "restore", targetId: "msg_9", offsetPx: -12 })
  })

  it("PUSH navigation skips restore and falls to the marker — choosing a stream is a fresh open", () => {
    expect(resolveStreamLanding({ ...base, isPushNavigation: true })).toEqual({
      kind: "marker",
      dividerEventId: "event_5",
    })
  })

  it("PUSH with 'latest' (or nothing unread) lands at the tail", () => {
    expect(resolveStreamLanding({ ...base, isPushNavigation: true, unreadOpenPosition: "latest" })).toEqual({
      kind: "tail",
    })
    expect(resolveStreamLanding({ ...base, isPushNavigation: true, dividerEventId: undefined })).toEqual({
      kind: "tail",
    })
  })

  it("a stale anchor (row not in the window) falls through to the marker instead of racing it", () => {
    expect(resolveStreamLanding({ ...base, anchorInWindow: false })).toEqual({
      kind: "marker",
      dividerEventId: "event_5",
    })
    expect(resolveStreamLanding({ ...base, anchorInWindow: false, unreadOpenPosition: "latest" })).toEqual({
      kind: "tail",
    })
  })

  it("no anchor at all: marker if unreads, else tail", () => {
    expect(resolveStreamLanding({ ...base, anchor: null })).toEqual({ kind: "marker", dividerEventId: "event_5" })
    expect(resolveStreamLanding({ ...base, anchor: null, unreadOpenPosition: "latest" })).toEqual({ kind: "tail" })
  })

  it("deep links and jump mode own the landing outright, even mid-load", () => {
    expect(resolveStreamLanding({ ...base, hasDeepLink: true })).toEqual({ kind: "deep-link" })
    expect(resolveStreamLanding({ ...base, isJumpMode: true })).toEqual({ kind: "deep-link" })
    expect(resolveStreamLanding({ ...base, hasDeepLink: true, isLoading: true, hasItems: false })).toEqual({
      kind: "deep-link",
    })
  })

  it("a user gesture owns the landing — nothing may move a position the user chose", () => {
    expect(resolveStreamLanding({ ...base, userInteractedAt: 42 })).toEqual({ kind: "owned" })
  })

  it("waits (without consuming the decision) while the window loads or is unpopulated — the cold-boot grace window must not consume a landing", () => {
    expect(resolveStreamLanding({ ...base, isLoading: true })).toBe("wait")
    // isLoading false + empty window = the IDB grace window (#1873's bug class).
    expect(resolveStreamLanding({ ...base, hasItems: false, anchorInWindow: false })).toBe("wait")
  })

  it("waits on marker inputs only when the marker branch is reachable", () => {
    // Pref unhydrated: a restore still resolves without it…
    expect(resolveStreamLanding({ ...base, unreadOpenPosition: null })).toEqual({
      kind: "restore",
      targetId: "msg_9",
      offsetPx: -12,
    })
    // …but with no restore in play the decision must wait for the pref.
    expect(resolveStreamLanding({ ...base, anchor: null, unreadOpenPosition: null })).toBe("wait")
    // Marker pref with an unresolved read frontier: consuming would open at
    // the tail forever — wait.
    expect(resolveStreamLanding({ ...base, anchor: null, readStateResolved: false })).toBe("wait")
  })
})

describe("isThreadConfirmedEmpty", () => {
  const joined = { eventType: "member_joined" as const }
  const reply = { eventType: "message_created" as const }

  it.each([
    ["an empty stream the load state already confirmed", true, true, undefined, true],
    ["cached membership rows with the server still to answer", false, true, undefined, false],
    ["cached membership rows after the server answered with a reply", false, true, [joined, reply], false],
    ["a server window of membership rows only", false, true, [joined], true],
    ["a session-cached server window of membership rows before the first cache read", false, false, [joined], false],
    ["a session-cached empty server window before the first cache read", false, false, [], false],
  ])("%s", (_name, isConfirmedEmpty, isResolved, bootstrapEvents, expected) => {
    const serverWindowHiddenOnly = bootstrapEvents && holdsOnlyThreadHiddenEvents(bootstrapEvents)
    expect(isThreadConfirmedEmpty({ isConfirmedEmpty, isResolved, serverWindowHiddenOnly })).toBe(expected)
  })
})
