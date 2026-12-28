import { afterEach, describe, it, expect, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import {
  classifyDeepLinkScrollTick,
  shouldStartHighlightClear,
  shouldHoldForDeepLink,
  useFirstPaintHold,
  useOwnedNavigationCancel,
  FIRST_PAINT_HOLD_MAX_MS,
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
import type { JumpResult } from "./conversation-overlay/jump"
import { localStartOfDayMs } from "@/lib/dates"

const DEADLINE = 4000

describe("classifyDeepLinkScrollTick", () => {
  it("keeps the loop active while the target is unchanged, unhandled, and within the deadline", () => {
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
    expect(shouldHoldForDeepLink({ ...base, holdExpired: true })).toBe(false)
  })

  it("releases when the target lands in the loaded window", () => {
    expect(shouldHoldForDeepLink({ ...base, deepLinkTargetLoaded: true })).toBe(false)
  })
})

describe("useFirstPaintHold", () => {
  const pending = { streamId: "stream_1", enabled: true, pending: true, eventsLoading: false, paintable: true }
  const renderHold = (initial: typeof pending) =>
    renderHook((args: typeof pending) => useFirstPaintHold(args), { initialProps: initial })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("should hold the first paint until the conversation list is in", () => {
    const hold = renderHold(pending)
    expect(hold.result.current).toBe(true)

    hold.rerender({ ...pending, pending: false })
    expect(hold.result.current).toBe(false)
  })

  it("should stop holding a second after the events are in, however slow the list is", () => {
    vi.useFakeTimers()
    const hold = renderHold({ ...pending, eventsLoading: true })
    act(() => vi.advanceTimersByTime(FIRST_PAINT_HOLD_MAX_MS * 5))
    expect(hold.result.current).toBe(true)

    hold.rerender(pending)
    act(() => vi.advanceTimersByTime(FIRST_PAINT_HOLD_MAX_MS - 1))
    expect(hold.result.current).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(hold.result.current).toBe(false)
  })

  it("should not hold a stream again when decryption becomes possible after its timeline painted", () => {
    const hold = renderHold({ ...pending, enabled: false })
    expect(hold.result.current).toBe(false)

    hold.rerender(pending)
    expect(hold.result.current).toBe(false)
  })

  it("should hold the first paint of events when nothing painted while decryption was impossible", () => {
    const hold = renderHold({ ...pending, enabled: false, paintable: false })

    hold.rerender(pending)
    expect(hold.result.current).toBe(true)
  })

  it("should never hold a draft or a stream that failed to load", () => {
    const hold = renderHold({ ...pending, enabled: false })
    expect(hold.result.current).toBe(false)
  })
})

describe("useOwnedNavigationCancel", () => {
  const navigation = () => {
    const state = { generation: 0, abandoned: 0 }
    const hook = renderHook(() =>
      useOwnedNavigationCancel(
        () => state.generation,
        () => state.abandoned++
      )
    )
    const navigate = (result: Promise<JumpResult>) => () => {
      state.generation++
      return result
    }
    return {
      state,
      own: (result = Promise.resolve<JumpResult>("shown")) => hook.result.current.own(navigate(result)),
      cancel: hook.result.current.cancel,
    }
  }

  it("should abandon the navigation it started when nothing else has navigated since", () => {
    const { state, own, cancel } = navigation()
    own()
    cancel()
    cancel()
    expect(state.abandoned).toBe(1)
  })

  it("should end its own navigation as superseded but leave alone a navigation someone else started after it", async () => {
    const { state, own, cancel } = navigation()
    const started = own(new Promise<JumpResult>(() => {}))
    state.generation++
    cancel()
    await expect(started).resolves.toBe("superseded")
    expect({ abandoned: state.abandoned, generation: state.generation }).toEqual({ abandoned: 0, generation: 2 })
  })

  it("should end the navigation it abandons as superseded without waiting for its history", async () => {
    const { state, own, cancel } = navigation()
    const started = own(new Promise<JumpResult>(() => {}))
    cancel()
    await expect(started).resolves.toBe("superseded")
    expect(state.abandoned).toBe(1)
  })

  it("should abandon nothing once the navigation it started has settled", async () => {
    const { state, own, cancel } = navigation()
    await own()
    cancel()
    expect(state.abandoned).toBe(0)
  })

  it("should abandon nothing when it has not started a navigation", () => {
    const { state, cancel } = navigation()
    cancel()
    expect(state.abandoned).toBe(0)
  })
})

describe("canActOnDeepLinkNavigation", () => {
  const base = { highlightMessageId: "msg_1", isLoading: false, isDraft: false, hasEvents: true }

  it("acts once the event window has hydrated", () => {
    expect(canActOnDeepLinkNavigation(base)).toBe(true)
  })

  it("defers while the window is still empty (regression: out-of-window target stuck behind holdForDeepLink)", () => {
    expect(canActOnDeepLinkNavigation({ ...base, hasEvents: false })).toBe(false)
  })
})

describe("computeScrollEdges", () => {
  const SCROLL_HEIGHT = 5000
  const CLIENT_HEIGHT = 800
  const PREFETCH = 1500

  it("leads the older fetch by prefetchPx — fires before the top is reached", () => {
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
    expect(shouldPrefetchOlderHistory({ ...base, followingLiveTail: true, scrollerScrollable: true })).toBe(false)
  })

  it("still pages in history at the tail when the window fits the viewport (not scrollable)", () => {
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
  const REF = new Date(2026, 0, 15, 12, 0, 0)
  const targetDayMs = localStartOfDayMs(REF)
  const dayMs = 24 * 60 * 60 * 1000
  const msg = (id: string, daysFromTarget: number) => ({
    eventType: "message_created" as const,
    createdAt: new Date(targetDayMs + daysFromTarget * dayMs + 12 * 60 * 60 * 1000).toISOString(),
    payload: { messageId: id },
  })

  it("scrolls directly when a loaded message sits strictly before the target day", () => {
    const events = [msg("m_before", -1), msg("m_anchor", 0), msg("m_after", 1)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBe("m_anchor")
  })

  it("fetches when every loaded message is newer than the target and older history exists", () => {
    const events = [msg("m_oldest_loaded", 5), msg("m_mid", 6), msg("m_newest", 7)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBeNull()
  })

  it("lands on the latest message when the target day is past the live tail", () => {
    const events = [msg("m_a", -10), msg("m_latest", -3)]
    expect(resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents: true, hasNewerEvents: false })).toBe("m_latest")
  })
})

describe("isChromeStripCollapsed", () => {
  it("collapses when the strip above the composer drops under the minimum", () => {
    expect(isChromeStripCollapsed(360, 230)).toBe(true)
    expect(isChromeStripCollapsed(400, 90)).toBe(false)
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
  "load-anchor": NonEmpty<LandingCase<"load-anchor">>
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
  anchorLoad: "idle",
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
      name: "a jump that superseded the anchor load owns the landing",
      args: { isJumpMode: true, anchorInWindow: false, anchorLoad: "failed" },
      expected: { kind: "deep-link" },
    },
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
    {
      name: "a user gesture during the anchor load owns the landing",
      args: { userInteractedAt: 42, anchorInWindow: false, anchorLoad: "loading" },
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
    {
      name: "the window loaded around a far-back anchor lands on the anchor, not as a deep link",
      args: { isJumpMode: true, anchorLoad: "loading" },
      expected: RESTORE_LANDING,
    },
  ],
  "load-anchor": [
    {
      name: "an anchor outside the window is loaded before anything lands, even with unreads waiting",
      args: { anchorInWindow: false },
      expected: "load-anchor",
    },
    {
      name: "nothing lands elsewhere while the anchor loads",
      args: { anchorInWindow: false, anchorLoad: "loading", unreadOpenPosition: "latest" },
      expected: "load-anchor",
    },
  ],
  marker: [
    {
      name: "PUSH navigation skips restore and falls to the marker, since choosing a stream is a fresh open",
      args: { isPushNavigation: true },
      expected: MARKER_LANDING,
    },
    {
      name: "an anchor that could not be loaded falls through to the marker instead of racing it",
      args: { anchorInWindow: false, anchorLoad: "failed" },
      expected: MARKER_LANDING,
    },
    { name: "no anchor with unreads lands on the marker", args: { anchor: null }, expected: MARKER_LANDING },
  ],
  tail: [
    {
      name: "an anchor that could not be loaded falls through to the tail with the latest preference",
      args: { anchorInWindow: false, anchorLoad: "failed", unreadOpenPosition: "latest" },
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
