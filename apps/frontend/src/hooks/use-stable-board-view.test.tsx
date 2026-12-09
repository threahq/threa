import { afterEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import type { BoardLens } from "@threahq/types"
import * as boardStoreModule from "@/stores/board-store"
import * as graphModule from "./use-conversation-graph"
import type { CachedBoardPost } from "@/db"
import {
  reconcileStableView,
  useStableBoardView,
  type BoardExclusionState,
  type BoardViewFilter,
  type CommittedView,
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

function pendingPost(id: string, activityMs: number): CachedBoardPost {
  return { ...post(id, activityMs), _status: "pending" } as unknown as CachedBoardPost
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

function committedOf(...posts: CachedBoardPost[]): CommittedView {
  return {
    order: posts.map((p) => p.id),
    activityById: new Map(posts.map((p) => [p.id, p._lastActivityMs])),
  }
}

const EMPTY: CommittedView = { order: [], activityById: new Map() }

describe("reconcileStableView", () => {
  it("commits the live order wholesale on the first non-empty snapshot", () => {
    const live = feed(post("a", 300), post("b", 200))
    const { committed, buffered } = reconcileStableView(EMPTY, live)
    expect(committed.order).toEqual(["a", "b"])
    expect(buffered).toEqual([])
  })

  it("buffers a fresh arrival above the floor instead of reordering", () => {
    const committed = committedOf(post("a", 300), post("b", 200))
    const live = feed(post("new", 500), post("a", 300), post("b", 200))
    const result = reconcileStableView(committed, live)
    expect(result.committed.order).toEqual(["a", "b"])
    expect(result.buffered).toEqual(["new"])
  })
})

describe("useStableBoardView", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }

  afterEach(() => vi.restoreAllMocks())

  it("holds order frozen and surfaces a fresh arrival as the new count", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    act(() => mockLive(feed(post("new", 500), post("a", 300), post("b", 200))))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.newCount).toBe(1)

    act(() => result.current.commit())
    expect(result.current.posts.map((p) => p.id)).toEqual(["new", "a", "b"])
    expect(result.current.newCount).toBe(0)
  })

  it("reveals the viewer's own pending post at top the moment it lands", () => {
    mockLive(feed(post("a", 300)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))
    act(() => mockLive(feed(pendingPost("mine", 600), post("a", 300))))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["mine", "a"])
    expect(result.current.newCount).toBe(0)
  })

  it("reveals ONLY the viewer's own pending card, leaving other users' arrivals buffered", () => {
    mockLive(feed(post("a", 300)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))
    act(() => mockLive(feed(pendingPost("mine", 900), post("x", 700), post("y", 600), post("a", 300))))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["mine", "a"])
    expect(result.current.newCount).toBe(2)
  })

  it("marks a committed card that left the raw feed as removed, keeping its slot until the next commit", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))
    act(() => mockLive(feed(post("a", 300))))
    rerender()
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect([...result.current.removedIds]).toEqual(["b"])
    act(() => result.current.commit())
    expect(result.current.posts.map((p) => p.id)).toEqual(["a"])
    expect([...result.current.removedIds]).toEqual([])
  })

  it("resets the committed view when the workspace changes", () => {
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
    expect(result.current.newCount).toBe(0)

    act(() => result.current.commit())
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
    expect(result.current.newCount).toBe(0)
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
    expect(result.current.hasRawPosts).toBe(true)
  })

  it("a label re-resolution (same selection) never resets the frozen view — the committed card is retained", () => {
    const a = anchoredPost("a", 300, "stream_a", "stream_a")
    const b = anchoredPost("b", 200, "stream_b", "stream_b")
    mockLive(feed(a, b))
    const { result, rerender } = renderHook(({ filter }) => useStableBoardView("ws_1", filter, undefined, undefined), {
      initialProps: { filter: excludeLabelsFilter("label_x", []) },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ filter: excludeLabelsFilter("label_x", ["stream_a"]) })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.newCount).toBe(0)

    act(() => result.current.commit())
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

  it("drops a hidden card immediately — even after it was committed and retained (the crux)", () => {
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

  it("should commit archived cards in activity order when showArchived toggles on", () => {
    const archived = { ...post("arch", 250), rootArchived: true } as CachedBoardPost
    mockLive(feed(post("a", 300), archived, post("b", 200)))
    const { result, rerender } = renderHook(({ filter }) => useStableBoardView("ws_1", filter, undefined, undefined), {
      initialProps: { filter: filterOf() },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ filter: filterOf({ showArchived: true }) })
    expect({ posts: result.current.posts.map((p) => p.id), newCount: result.current.newCount }).toEqual({
      posts: ["a", "arch", "b"],
      newCount: 0,
    })
  })

  it("drops a committed card the instant its root joins the archived index", () => {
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
    expect(result.current.newCount).toBe(1)

    rerender({ filter: filterOf({ archivedRootIds: new Set(["stream_x"]) }) })
    expect(result.current.posts.map((p) => p.id)).toEqual(["b"])
    expect(result.current.newCount).toBe(1)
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

  it("drops a card immediately once its stream leaves the unread set — even after commit (the crux)", () => {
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

  it("renders a resolved-draft card with the removal treatment in place, then drops it on the next commit", () => {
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

    act(() => result.current.commit())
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
    expect(result.current).toMatchObject({ posts: [], isLoading: true, newCount: 0, hasRawPosts: true })

    rerender({ seed: { settled: true, newest: { id: "conv_fresh", activityMs: 900 } } })
    expect(result.current.posts).toEqual([])
    expect(result.current.isLoading).toBe(true)
    expect(result.current.newCount).toBe(0)

    act(() => mockLive(feed(post("conv_fresh", 900), post("a", 300), post("b", 200))))
    rerender({ seed: { settled: true, newest: { id: "conv_fresh", activityMs: 900 } } })
    expect(result.current.posts.map((p) => p.id)).toEqual(["conv_fresh", "a", "b"])
    expect(result.current.newCount).toBe(0)
    expect(result.current.isLoading).toBe(false)
  })

  it("the offline/timeout escape hatch commits what it has, and buffers arrivals after it", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(({ seed }) => useStableBoardView("ws_1", ALL, undefined, seed), {
      initialProps: { seed: { settled: true, newest: null } },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    act(() => mockLive(feed(post("fresh", 900), post("a", 300), post("b", 200))))
    rerender({ seed: { settled: true, newest: null } })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.newCount).toBe(1)
  })

  it("a workspace switch re-arms the gate — the previous workspace's cached rows never commit", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(({ ws, seed }) => useStableBoardView(ws, ALL, undefined, seed), {
      initialProps: { ws: "ws_1", seed: { settled: true, newest: null } },
    })
    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])

    rerender({ ws: "ws_2", seed: { settled: false, newest: null } })
    expect(result.current.posts).toEqual([])
    expect(result.current.isLoading).toBe(true)
    expect(result.current.newCount).toBe(0)
  })
})

describe("useStableBoardView — existing-card activity", () => {
  let liveValue: CachedBoardPost[] | undefined
  function mockLive(value: CachedBoardPost[] | undefined) {
    liveValue = value
    vi.spyOn(boardStoreModule, "useBoardPosts").mockImplementation(() => liveValue)
  }

  afterEach(() => vi.restoreAllMocks())

  it("counts only new conversations, never activity on an already-committed card", () => {
    mockLive(feed(post("a", 300), post("b", 200)))
    const { result, rerender } = renderHook(() => useStableBoardView("ws_1", ALL, undefined, undefined))

    act(() => mockLive(feed(post("b", 900), post("new", 700), post("a", 300))))
    rerender()

    expect(result.current.posts.map((p) => p.id)).toEqual(["a", "b"])
    expect(result.current.newCount).toBe(1)
  })
})
