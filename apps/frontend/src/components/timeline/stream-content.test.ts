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
  type StreamLanding,
  isChromeStripCollapsed,
  isTypingChromeHidden,
  isThreadConfirmedEmpty,
  holdsOnlyThreadHiddenEvents,
  shouldAutoMarkRead,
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
})

describe("shouldStartHighlightClear", () => {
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

  it("does not stack a second fetch while one is already in flight", () => {
    expect(shouldPrefetchOlderHistory({ ...base, isFetchingOlder: true })).toBe(false)
  })
})

describe("shouldRunEdgePagination", () => {
  it("blocks automatic edge prefetch after landing in a jump window before user scroll", () => {
    expect(shouldRunEdgePagination({ scrollRefineActive: false, isJumpMode: true, userInteractedAt: 0 })).toBe(false)
  })

  it("allows edge prefetch in jump mode after a genuine user scroll", () => {
    expect(shouldRunEdgePagination({ scrollRefineActive: false, isJumpMode: true, userInteractedAt: 123 })).toBe(true)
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

  it("lands on the latest message when the target day is past the live tail", () => {
    // Picking today when the last message was days ago: the newest loaded
    // message is the closest one to the target.
    const events = [msg("m_a", -10), msg("m_latest", -3)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBe("m_latest")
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
})

describe("isTypingChromeHidden", () => {
  it("hides date and jump chrome throughout focused mobile typing", () => {
    expect(isTypingChromeHidden(false, true)).toBe(true)
    expect(isTypingChromeHidden(true, false)).toBe(true)
    expect(isTypingChromeHidden(false, false)).toBe(false)
  })
})

type LandingArgs = Parameters<typeof resolveStreamLanding>[0]
type LandingCase<Expected> = { name: string; args: Partial<LandingArgs>; expected: Expected }
type NonEmpty<T> = readonly [T, ...T[]]
type LandingDecisionTable = {
  [K in StreamLanding["kind"]]: NonEmpty<LandingCase<Extract<StreamLanding, { kind: K }>>>
} & {
  wait: NonEmpty<LandingCase<"wait">>
}

const LANDING_BASE: LandingArgs = {
  hasDeepLink: false,
  isJumpMode: false,
  userInteractedAt: 0,
  isLoading: false,
  hasItems: true,
  isPushNavigation: false,
  anchor: { targetId: "msg_9", offsetPx: -12 },
  anchorInWindow: true,
  unreadOpenPosition: "marker",
  readStateResolved: true,
  dividerEventId: "event_5",
}

const RESTORE_LANDING = { kind: "restore", targetId: "msg_9", offsetPx: -12 } as const
const MARKER_LANDING = { kind: "marker", dividerEventId: "event_5" } as const

const LANDING_CASES = {
  "deep-link": [
    { name: "a deep link owns the landing outright", args: { hasDeepLink: true }, expected: { kind: "deep-link" } },
    { name: "jump mode owns the landing outright", args: { isJumpMode: true }, expected: { kind: "deep-link" } },
    {
      name: "a deep link owns the landing even mid-load",
      args: { hasDeepLink: true, isLoading: true, hasItems: false },
      expected: { kind: "deep-link" },
    },
  ],
  owned: [
    {
      name: "a user gesture owns the landing, so nothing moves a position the user chose",
      args: { userInteractedAt: 42 },
      expected: { kind: "owned" },
    },
  ],
  restore: [
    {
      name: "restore outranks marker: a continuation open with a live anchor lands on the anchor even with unreads waiting",
      args: {},
      expected: RESTORE_LANDING,
    },
    {
      name: "an unhydrated unread preference still resolves a restore",
      args: { unreadOpenPosition: null },
      expected: RESTORE_LANDING,
    },
  ],
  marker: [
    {
      name: "PUSH navigation skips restore and falls to the marker, since choosing a stream is a fresh open",
      args: { isPushNavigation: true },
      expected: MARKER_LANDING,
    },
    {
      name: "a stale anchor (row not in the window) falls through to the marker instead of racing it",
      args: { anchorInWindow: false },
      expected: MARKER_LANDING,
    },
    { name: "no anchor with unreads lands on the marker", args: { anchor: null }, expected: MARKER_LANDING },
  ],
  tail: [
    {
      name: "a stale anchor with the latest preference falls through to the tail",
      args: { anchorInWindow: false, unreadOpenPosition: "latest" },
      expected: { kind: "tail" },
    },
    {
      name: "no anchor with the latest preference lands on the tail",
      args: { anchor: null, unreadOpenPosition: "latest" },
      expected: { kind: "tail" },
    },
  ],
  wait: [
    {
      name: "waits without consuming the decision while the window loads",
      args: { isLoading: true },
      expected: "wait",
    },
    {
      name: "waits through the cold-boot IDB grace window, where loading is done but the window is empty (#1873)",
      args: { hasItems: false, anchorInWindow: false },
      expected: "wait",
    },
    {
      name: "waits for the unread preference when no restore is in play",
      args: { anchor: null, unreadOpenPosition: null },
      expected: "wait",
    },
    {
      name: "waits on an unresolved read frontier under the marker preference, which would otherwise open at the tail for good",
      args: { anchor: null, readStateResolved: false },
      expected: "wait",
    },
  ],
} as const satisfies LandingDecisionTable

describe("resolveStreamLanding", () => {
  it.each(Object.values(LANDING_CASES).flat())("$name", ({ args, expected }) => {
    expect(resolveStreamLanding({ ...LANDING_BASE, ...args })).toEqual(expected)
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

describe("shouldAutoMarkRead", () => {
  const open = {
    isDraft: false,
    isLoading: false,
    isJumpMode: false,
    settledAtBottom: true,
    paneCovered: false,
    revealed: true,
  }

  it("should not auto-mark read when the pane is covered or the virtualized settle is still running", () => {
    expect({
      open: shouldAutoMarkRead(open),
      covered: shouldAutoMarkRead({ ...open, paneCovered: true }),
      settling: shouldAutoMarkRead({ ...open, settledAtBottom: false }),
    }).toEqual({ open: true, covered: false, settling: false })
  })
})
