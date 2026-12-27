import { afterEach, describe, expect, it, vi } from "vitest"
import { startTransition, Suspense, use } from "react"
import { act, render, renderHook } from "@testing-library/react"
import type { BoardLens } from "@threahq/types"
import * as boardStoreModule from "@/stores/board-store"
import * as graphModule from "./use-conversation-graph"
import type { CachedBoardPost } from "@/db"
import type { BoardPlace } from "@/lib/board/place-storage"
import {
  EMPTY_VIEW,
  findArrivals,
  markSeen,
  placeArrivals,
  reconcilePlacedView,
  restorePlacedView,
  settleArrivals,
  useStableBoardView,
  type BoardExclusionState,
  type BoardViewFilter,
  type PlacedView,
  type StableBoardView,
} from "./use-stable-board-view"

function filterOf(over: Partial<BoardViewFilter> = {}): BoardViewFilter {
  return {
    lens: "all",
    scope: null,
    types: null,
    excludeStreams: null,
    excludeTypes: null,
    labels: null,
    excludeLabels: null,
    unread: null,
    drafts: null,
    showArchived: false,
    archivedRootIds: new Set<string>(),
    ...over,
  }
}

const ALL: BoardViewFilter = filterOf()

function lensFilter(lens: BoardLens): BoardViewFilter {
  return filterOf({ lens })
}

function scopeFilter(ids: string[], lens: BoardLens = "all"): BoardViewFilter {
  return filterOf({ lens, scope: { key: [...ids].sort().join(","), ids: new Set(ids) } })
}

function unreadFilter(streamIds: string[]): BoardViewFilter {
  return filterOf({ unread: { key: "true", streamIds: new Set(streamIds) } })
}

function draftsFilter(conversationIds: string[], subtopicMessageIds: string[] = []): BoardViewFilter {
  return filterOf({
    drafts: {
      key: "true",
      conversationIds: new Set(conversationIds),
      subtopicMessageIds: new Set(subtopicMessageIds),
    },
  })
}

function post(id: string, activityMs: number): CachedBoardPost {
  return {
    id,
    workspaceId: "ws_1",
    _lastActivityMs: activityMs,
    _cachedAt: activityMs,
    conversation: { id, lastActivityAt: new Date(activityMs).toISOString() },
    openingMessage: null,
    recentMessages: [],
    totalReplies: 0,
  } as unknown as CachedBoardPost
}

function lensPost(
  id: string,
  activityMs: number,
  opts: {
    status?: "active" | "stalled" | "resolved"
    completenessScore?: number
    isMine?: boolean
  }
): CachedBoardPost {
  const base = post(id, activityMs)
  return {
    ...base,
    isMine: opts.isMine ?? false,
    conversation: {
      ...base.conversation,
      status: opts.status ?? "active",
      completenessScore: opts.completenessScore ?? 5,
    },
  } as unknown as CachedBoardPost
}

function streamPost(id: string, activityMs: number, rootStreamId: string): CachedBoardPost {
  return { ...post(id, activityMs), rootStreamId } as unknown as CachedBoardPost
}

function feed(...posts: CachedBoardPost[]): CachedBoardPost[] {
  return [...posts].sort((a, b) => b._lastActivityMs - a._lastActivityMs)
}

const viewOf = (...posts: CachedBoardPost[]) => reconcilePlacedView(EMPTY_VIEW, feed(...posts))

function placeAll({ arrivals, place }: StableBoardView) {
  place(arrivals, null, () => false)
}

describe("placing arrivals", () => {
  const a = post("a", 500)
  const b = post("b", 400)
  const c = post("c", 300)
  const d = post("d", 200)

  function arrive(view: PlacedView, live: CachedBoardPost[], above: string | null) {
    const ids = new Set(live.map((p) => p.id))
    return placeArrivals(view, findArrivals(view, live), { above, keeps: (id) => ids.has(id) })
  }

  it("takes the live order as it is on the first snapshot", () => {
    expect(viewOf(a, b).order).toEqual(["a", "b"])
    expect(findArrivals(viewOf(a, b), feed(a, b))).toEqual([])
  })

  it("leaves the order alone until an arrival is placed", () => {
    const view = viewOf(a, b)
    const live = feed(post("new", 900), a, b)
    expect(reconcilePlacedView(view, live)).toBe(view)
    expect(findArrivals(view, live)).toMatchObject([{ kind: "new", activityMs: 900, post: { id: "new" } }])
  })

  it("puts new and moved cards on top, newest activity first, keeping everything else in order", () => {
    const placed = arrive(viewOf(a, b, c, d), feed(post("c", 900), post("n1", 800), post("n2", 950), a, b, d), "a")
    expect(placed.order).toEqual(["n2", "c", "n1", "a", "b", "d"])
    expect(placed.activityById.get("c")).toBe(900)
  })

  it("joins a later arrival to the top group by its own activity", () => {
    const first = arrive(viewOf(a, b), feed(post("n2", 950), a, b), "a")
    const second = arrive(first, feed(post("n1", 800), post("n2", 950), a, b), "a")
    expect(second.order).toEqual(["n2", "n1", "a", "b"])
  })

  it("never places a counted arrival below the first card on screen", () => {
    const first = arrive(viewOf(a, b), feed(post("n2", 950), a, b), "a")
    const late = arrive(first, feed(post("n1", 800), post("n2", 950), a, b), "n2")
    expect(late.order).toEqual(["n1", "n2", "a", "b"])
    expect(late.activityById.get("n1")).toBe(950)
  })

  it("moves a card that sits above the viewport as well", () => {
    expect(arrive(viewOf(a, b, c, d), feed(a, post("b", 900), c, d), "d").order).toEqual(["b", "a", "c", "d"])
  })

  it("places an older conversation at its own activity, and one older than the floor at the end", () => {
    const view = viewOf(a, b, d)
    const live = feed(a, b, c, d, post("old", 100))
    const paged = reconcilePlacedView(view, live)
    expect(paged.order).toEqual(["a", "b", "d", "old"])
    expect(findArrivals(paged, live)).toMatchObject([{ kind: "gap", post: { id: "c" } }])
    expect(arrive(paged, live, "a").order).toEqual(["a", "b", "c", "d", "old"])
  })

  it("keeps a settled card's place and day, and moves it on its next activity", () => {
    const view = viewOf(a, b, c)
    const once = feed(a, b, post("c", 900))
    const settled = settleArrivals(view, findArrivals(view, once))
    expect(settled.order).toEqual(["a", "b", "c"])
    expect(settled.activityById.get("c")).toBe(300)
    expect(findArrivals(settled, once)).toEqual([])
    expect(arrive(settled, feed(a, b, post("c", 950)), "a").order).toEqual(["c", "a", "b"])
  })

  it("counts new and moved cards until they are seen, but not settled ones, older ones or the viewer's own", () => {
    const view = viewOf(a, b, d)
    const settled = settleArrivals(view, findArrivals(view, feed(a, post("b", 700), d)))
    const placed = arrive(settled, feed(post("new", 900), post("d", 800), post("b", 700), a, c), "a")
    expect(placed.unseen).toEqual(new Set(["new", "d"]))
    expect(markSeen(placed, ["d"]).unseen).toEqual(new Set(["new"]))
  })

  it("puts a conversation the viewer started on top without counting it", () => {
    const mine = { kind: "own" as const, post: post("mine", 900), activityMs: 900 }
    const placed = placeArrivals(viewOf(a, b), [mine], { above: "b", keeps: () => true })
    expect(placed).toMatchObject({ order: ["mine", "a", "b"], ownNewest: "mine", unseen: new Set() })
  })

  it("stops counting an unseen card that left the feed", () => {
    const placed = arrive(viewOf(a), feed(post("n1", 900), a), "a")
    expect(arrive(placed, feed(post("n2", 950), a), "a").unseen).toEqual(new Set(["n2"]))
  })

  it("drops cards that left the feed when it places, except the ones still in use", () => {
    const view = viewOf(a, b, c, d)
    const live = feed(post("new", 900), a, d)
    const placed = placeArrivals(view, findArrivals(view, live), {
      above: "a",
      keeps: (id) => live.some((p) => p.id === id) || id === "b",
    })
    expect(placed.order).toEqual(["new", "a", "b", "d"])
  })
})

describe("coming back", () => {
  const live = feed(post("a", 500), post("b", 400), post("c", 300), post("d", 200))
  const left: BoardPlace = {
    cards: [
      { id: "b", placedMs: 400, offsetPx: 20 },
      { id: "c", placedMs: 300, offsetPx: 320 },
    ],
    settledMs: 500,
    unseen: ["a"],
    unseenDismissed: false,
  }
  const comeBack = (posts: CachedBoardPost[], own: string[] = []) =>
    restorePlacedView(posts, left, (candidate) => own.includes(candidate.id), 1000)
  const without = (...ids: string[]) => live.filter(({ id }) => !ids.includes(id))

  it("lands on the card that was being read, with what was unseen still counted", () => {
    expect(comeBack(live)).toMatchObject({
      order: ["a", "b", "c", "d"],
      landing: { id: "b", offsetPx: 20 },
      unseen: new Set(["a"]),
      restoredAtMs: 1000,
    })
    expect(findArrivals(comeBack(live), live)).toEqual([])
  })

  it("leaves everything newer than the visit out, to join above and count", () => {
    const now = feed(...without("d"), post("new", 900), post("d", 800))
    expect(comeBack(now).order).toEqual(["a", "b", "c"])
    expect(findArrivals(comeBack(now), now)).toMatchObject([
      { kind: "new", post: { id: "new" } },
      { kind: "new", post: { id: "d" } },
    ])
  })

  it("lands on the next card on screen, where that one was, when the remembered one moved", () => {
    expect(comeBack(feed(...without("b"), post("b", 900)))).toMatchObject({
      order: ["a", "c", "d"],
      landing: { id: "c", offsetPx: 320 },
    })
  })

  it("lands on the nearest older card when everything on screen is gone, or the last one when none is older", () => {
    expect(comeBack(without("b", "c")).landing).toEqual({ id: "d", offsetPx: 20 })
    expect(comeBack(without("b", "c", "d")).landing).toEqual({ id: "a", offsetPx: 20 })
  })

  it("keeps a card on screen that only the viewer replied to since", () => {
    const now = feed(...without("b"), post("b", 900))
    const view = comeBack(now, ["b"])
    expect(view).toMatchObject({ order: ["a", "b", "c", "d"], landing: { id: "b" } })
    expect(findArrivals(view, now)).toEqual([])
  })

  it("keeps the place of a card that got activity while it was on screen", () => {
    const view = comeBack(feed(...without("c"), post("c", 450)))
    expect(view.order).toEqual(["a", "b", "c", "d"])
    expect(view.activityById.get("c")).toBe(300)
  })

  it("starts from the top when nothing kept its place", () => {
    expect(comeBack(feed(post("x", 900), post("y", 800)))).toMatchObject({ order: ["x", "y"], landing: null })
  })
})

describe("useStableBoardView", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }

  afterEach(() => vi.restoreAllMocks())

  it("drops the previous view's cards when the first render of a new view was thrown away", async () => {
    mockLive(feed(streamPost("a", 300, "s1"), streamPost("b", 200, "s2")))
    const loaded = Promise.withResolvers<void>()
    const shown: string[][] = []
    function Feed({ filter, wait }: { filter: BoardViewFilter; wait?: Promise<void> }) {
      const { posts } = useStableBoardView("ws_1", filter, undefined, undefined)
      if (wait) use(wait)
      shown.push(posts.map(({ id }) => id))
      return null
    }
    const at = (filter: BoardViewFilter, wait?: Promise<void>) => (
      <Suspense>
        <Feed filter={filter} wait={wait} />
      </Suspense>
    )
    const { rerender } = render(at(ALL))
    expect(shown.at(-1)).toEqual(["a", "b"])
    await act(async () => startTransition(() => rerender(at(scopeFilter(["s2"]), loaded.promise))))
    await act(async () => loaded.resolve())
    expect(shown.at(-1)).toEqual(["b"])
  })

  it("holds the order and reports a fresh arrival until it is placed", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    act(() => mockLive(feed(post("new", 500), post("a", 300), post("b", 200))))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.arrivals).toHaveLength(1)

    act(() => placeAll(result.current))
    expect(result.current.posts.map((p) => p.id)).toEqual(["new", "a", "b"])
    expect(result.current.arrivals).toHaveLength(0)
  })

  it("marks a placed card that left the raw feed as removed, keeping its slot until arrivals are placed", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))
    act(() => mockLive(feed(post("a", 300))))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect([...result.current.removedIds]).toEqual(["b"])
    act(() => placeAll(result.current))
    expect(result.current.posts.map((p) => p.id)).toEqual(["a"])
    expect([...result.current.removedIds]).toEqual([])
  })

  it("resets the placed view when the workspace changes", () => {
    mockLive(feed(post("a", 300)))
    const { result, rerender } = renderHook(({ ws }) => useStableBoardView(ws, ALL, undefined, undefined), {
      initialProps: { ws: "ws_1" },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a"])
    act(() => mockLive(feed(post("z", 900))))
    rerender({ ws: "ws_2" })
    expect(result.current.posts.map((p) => p.id)).toEqual(["z"])
  })

  it("keeps an acted-on card in place when it stops matching the lens (never yanked)", () => {
    const mine = lensPost("s", 300, { isMine: true })
    const idle = lensPost("i", 200, { isMine: true })
    mockLive(feed(mine, idle))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", lensFilter("mine"), undefined, undefined))
    expect(result.current.posts.map((p) => p.id)).toEqual(["s", "i"])

    act(() => mockLive(feed(lensPost("s", 900, { isMine: false }), idle)))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["s", "i"])
    expect(result.current.arrivals).toHaveLength(0)

    act(() => placeAll(result.current))
    expect(result.current.posts.map((p) => p.id)).toEqual(["i"])
  })

  function scopedPost(id: string, activityMs: number, rootStreamId: string): CachedBoardPost {
    return { ...post(id, activityMs), rootStreamId } as CachedBoardPost
  }

  it("shows only posts whose root stream is in scope", () => {
    const inScope = scopedPost("a", 300, "stream_root")
    const threadUnderScope = scopedPost("t", 250, "stream_root")
    const outOfScope = scopedPost("z", 400, "stream_other")
    mockLive(feed(inScope, threadUnderScope, outOfScope))
    const { result } = renderHook(() => useStableBoardView("ws_1", scopeFilter(["stream_root"]), undefined, undefined))
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "t"])
  })

  it("folds a branch conversation into its visible parent — one card, effective activity, folded streams", () => {
    const base = post("parent", 300)
    const parent = {
      ...base,
      streamIds: ["root"],
      conversation: { ...base.conversation, streamId: "root", messageIds: ["m1"] },
    } as CachedBoardPost
    const childBase = post("child", 900)
    const child = {
      ...childBase,
      streamIds: ["t1"],
      conversation: { ...childBase.conversation, streamId: "t1", messageIds: ["c1"] },
    } as CachedBoardPost
    const other = post("other", 500)

    const threadRow = { id: "t1", type: "thread", parentStreamId: "root", parentMessageId: "m1", rootStreamId: "root" }
    vi.spyOn(graphModule, "useStreamStructuralIndex").mockReturnValue({
      streamsById: new Map([["t1", threadRow]]),
      threadsByAnchorId: new Map([["m1", threadRow]]),
    } as unknown as ReturnType<typeof graphModule.useStreamStructuralIndex>)
    vi.spyOn(graphModule, "useConversationGraph").mockReturnValue({
      conversationByAnchorStreamId: new Map([["t1", child]]),
      conversationIdByMemberMessageId: new Map([
        ["m1", "parent"],
        ["c1", "child"],
      ]),
      conversationById: new Map([
        ["parent", parent],
        ["child", child],
        ["other", other],
      ]),
    } as unknown as ReturnType<typeof graphModule.useConversationGraph>)

    mockLive(feed(child, other, parent))
    const { result } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))
    expect(result.current.posts.map((p) => p.id)).toEqual(["parent", "other"])
    expect(result.current.arrivals).toHaveLength(0)
    expect(result.current.posts[0].streamIds).toEqual(expect.arrayContaining(["root", "t1"]))
    expect(parent.streamIds).toEqual(["root"])
    expect(parent._lastActivityMs).toBe(300)
  })
})

describe("useStableBoardView — negative & label filters", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }
  afterEach(() => vi.restoreAllMocks())

  function anchoredPost(id: string, activityMs: number, anchorId: string, rootId: string): CachedBoardPost {
    const base = post(id, activityMs)
    return {
      ...base,
      rootStreamId: rootId,
      conversation: { ...base.conversation, streamId: anchorId },
    } as CachedBoardPost
  }

  function excludeStreamsFilter(ids: string[]): BoardViewFilter {
    return filterOf({ excludeStreams: { key: [...ids].sort().join(","), ids: new Set(ids) } })
  }

  function labelsFilter(key: string, streamIds: string[]): BoardViewFilter {
    return filterOf({ labels: { key, streamIds: new Set(streamIds) } })
  }

  function excludeLabelsFilter(key: string, streamIds: string[]): BoardViewFilter {
    return filterOf({ excludeLabels: { key, streamIds: new Set(streamIds) } })
  }

  it("vetoes by ROOT — a thread under an excluded channel drops with it", () => {
    const inChannel = anchoredPost("a", 300, "stream_gh", "stream_gh")
    const inThread = anchoredPost("t", 250, "thread_1", "stream_gh")
    const other = anchoredPost("z", 400, "stream_ok", "stream_ok")
    mockLive(feed(inChannel, inThread, other))
    const { result } = renderHook(() =>
      useStableBoardView("ws_1", excludeStreamsFilter(["stream_gh"]), undefined, undefined)
    )
    expect(result.current.posts.map((p) => p.id)).toEqual(["z"])
  })

  it("exclusion wins over an include scope naming the same stream", () => {
    const a = anchoredPost("a", 300, "stream_x", "stream_x")
    mockLive(feed(a))
    const filter = filterOf({
      scope: { key: "stream_x", ids: new Set(["stream_x"]) },
      excludeStreams: { key: "stream_x", ids: new Set(["stream_x"]) },
    })
    const { result } = renderHook(() => useStableBoardView("ws_1", filter, undefined, undefined))
    expect(result.current.posts).toEqual([])
  })

  it("a label scope that resolves to no streams matches NOTHING, not everything", () => {
    mockLive(feed(post("a", 300)))
    const { result } = renderHook(() => useStableBoardView("ws_1", labelsFilter("label_x", []), undefined, undefined))
    expect(result.current.posts).toEqual([])
    expect(result.current.rawIds.size).toBeGreaterThan(0)
  })

  it("a label re-resolution (same selection) never resets the frozen view — the placed card is retained", () => {
    const a = anchoredPost("a", 300, "stream_a", "stream_a")
    const b = anchoredPost("b", 200, "stream_b", "stream_b")
    mockLive(feed(a, b))
    const { result, rerender } = renderHook(({ filter }) => useStableBoardView("ws_1", filter, undefined, undefined), {
      initialProps: { filter: excludeLabelsFilter("label_x", []) },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ filter: excludeLabelsFilter("label_x", ["stream_a"]) })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.arrivals).toHaveLength(0)

    act(() => placeAll(result.current))
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])
  })
})

describe("useStableBoardView — hide & mute exclusions", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }
  afterEach(() => vi.restoreAllMocks())

  function exclOf(over: Partial<BoardExclusionState> = {}): BoardExclusionState {
    return { hidden: new Map(), muted: new Set(), muteActive: true, ...over }
  }

  const NO_EXCL = exclOf()

  it("drops a hidden card immediately — even after it was placed and retained (the crux)", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(({ excl }) => useStableBoardView("ws_1", ALL, excl, undefined), {
      initialProps: { excl: NO_EXCL },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ excl: exclOf({ hidden: new Map([["a", 400]]) }) })
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])
  })

  it("should show a hidden card again when its activity passes hiddenAt", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const hideA = exclOf({ hidden: new Map([["a", 400]]) })
    const { result, rerender } = renderHook(({ excl }) => useStableBoardView("ws_1", ALL, excl, undefined), {
      initialProps: { excl: NO_EXCL },
    })
    rerender({ excl: hideA })
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])

    act(() => mockLive(feed(post("a", 500), post("b", 200))))
    rerender({ excl: hideA })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
  })

  it("drops a muted stream's cards when mute is active", () => {
    mockLive(feed(streamPost("a", 300, "stream_x"), streamPost("b", 200, "stream_y")))
    const { result } = renderHook(() =>
      useStableBoardView("ws_1", ALL, exclOf({ muted: new Set(["stream_x"]) }), undefined)
    )
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])
  })

  it("should place archived cards in activity order when showArchived toggles on", () => {
    const archived = { ...post("arch", 250), rootArchived: true } as CachedBoardPost
    mockLive(feed(post("a", 300), archived, post("b", 200)))
    const { result, rerender } = renderHook(({ filter }) => useStableBoardView("ws_1", filter, undefined, undefined), {
      initialProps: { filter: filterOf() },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ filter: filterOf({ showArchived: true }) })
    expect({ posts: result.current.posts.map((p) => p.id), arrivals: result.current.arrivals }).toEqual({
      posts: ["a", "arch", "b"],
      arrivals: [],
    })
  })

  it("drops a placed card the instant its root joins the archived index", () => {
    mockLive(feed(streamPost("a", 300, "stream_x"), streamPost("b", 200, "stream_y")))
    const { result, rerender } = renderHook(({ filter }) => useStableBoardView("ws_1", filter, undefined, undefined), {
      initialProps: { filter: filterOf() },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    act(() =>
      mockLive(
        feed(streamPost("new", 500, "stream_y"), streamPost("a", 300, "stream_x"), streamPost("b", 200, "stream_y"))
      )
    )
    rerender({ filter: filterOf() })
    expect(result.current.arrivals).toHaveLength(1)

    rerender({ filter: filterOf({ archivedRootIds: new Set(["stream_x"]) }) })
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])
    expect(result.current.arrivals).toHaveLength(1)
  })
})

describe("useStableBoardView — unread filter", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }
  afterEach(() => vi.restoreAllMocks())

  it("shows only posts on an unread root stream, falling back to the anchor stream id without one", () => {
    const legacy = {
      ...post("c", 100),
      conversation: { ...post("c", 100).conversation, streamId: "stream_anchor" },
    } as CachedBoardPost
    mockLive(feed(streamPost("a", 300, "stream_unread"), streamPost("b", 200, "stream_read"), legacy))
    const { result } = renderHook(() =>
      useStableBoardView("ws_1", unreadFilter(["stream_unread", "stream_anchor"]), undefined, undefined)
    )
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "c"])
  })

  it("drops a card immediately once its stream leaves the unread set — even after it was placed (the crux)", () => {
    mockLive(feed(streamPost("a", 300, "stream_x"), streamPost("b", 200, "stream_y")))
    const { result, rerender } = renderHook(({ filter }) => useStableBoardView("ws_1", filter, undefined, undefined), {
      initialProps: { filter: unreadFilter(["stream_x", "stream_y"]) },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ filter: unreadFilter(["stream_y"]) })
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])
  })
})

describe("useStableBoardView — drafts filter", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }
  afterEach(() => vi.restoreAllMocks())

  it("shows only conversations carrying a draft", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result } = renderHook(() => useStableBoardView("ws_1", draftsFilter(["a"]), undefined, undefined))
    expect(result.current.posts.map((p) => p.id)).toEqual(["a"])
  })

  it("renders a resolved-draft card with the removal treatment in place, then drops it when arrivals are placed", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(({ filter }) => useStableBoardView("ws_1", filter, undefined, undefined), {
      initialProps: { filter: draftsFilter(["a", "b"]) },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ filter: draftsFilter(["b"]) })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect([...result.current.removedIds]).toEqual(["a"])
    expect([...result.current.draftResolvedIds]).toEqual(["a"])
    expect(result.current.removedSuccessorById.has("a")).toBe(false)

    act(() => placeAll(result.current))
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])
    expect(result.current.removedIds.size).toBe(0)
  })
})

describe("useStableBoardView seed gate", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }

  afterEach(() => vi.restoreAllMocks())

  it("holds the stale feed until the seeded rows LAND in the feed, not merely until the query settles", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(({ seed }) => useStableBoardView("ws_1", ALL, undefined, seed), {
      initialProps: { seed: { settled: false, newest: { id: "conv_fresh", activityMs: 900 } } },
    })
    expect(result.current).toMatchObject({ posts: [], isLoading: true, arrivals: [] })
    expect(result.current.rawIds.size).toBeGreaterThan(0)

    rerender({ seed: { settled: true, newest: { id: "conv_fresh", activityMs: 900 } } })
    expect(result.current.posts).toEqual([])
    expect(result.current.isLoading).toBe(true)
    expect(result.current.arrivals).toHaveLength(0)

    act(() => mockLive(feed(post("conv_fresh", 900), post("a", 300), post("b", 200))))
    rerender({ seed: { settled: true, newest: { id: "conv_fresh", activityMs: 900 } } })
    expect(result.current.posts.map((p) => p.id)).toEqual(["conv_fresh", "a", "b"])
    expect(result.current.arrivals).toHaveLength(0)
    expect(result.current.isLoading).toBe(false)
  })

  it("the offline/timeout escape hatch shows what it has, and holds arrivals after it", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(({ seed }) => useStableBoardView("ws_1", ALL, undefined, seed), {
      initialProps: { seed: { settled: true, newest: null } },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    act(() => mockLive(feed(post("fresh", 900), post("a", 300), post("b", 200))))
    rerender({ seed: { settled: true, newest: null } })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.arrivals).toHaveLength(1)
  })

  it("a workspace switch re-arms the gate — the previous workspace's cached rows never show", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(({ ws, seed }) => useStableBoardView(ws, ALL, undefined, seed), {
      initialProps: { ws: "ws_1", seed: { settled: true, newest: null } },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ ws: "ws_2", seed: { settled: false, newest: null } })
    expect(result.current.posts).toEqual([])
    expect(result.current.isLoading).toBe(true)
    expect(result.current.arrivals).toHaveLength(0)
  })
})

describe("useStableBoardView — existing-card activity", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }

  afterEach(() => vi.restoreAllMocks())

  it("reports activity on a placed card without moving it, until it is settled", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))

    act(() => mockLive(feed(post("b", 900), post("a", 300))))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.arrivals).toMatchObject([{ kind: "moved", activityMs: 900, post: { id: "b" } }])

    act(() => result.current.settle(result.current.arrivals))
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.arrivals).toEqual([])
  })
})
