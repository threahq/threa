import { describe, it, expect } from "vitest"
import type { CachedBoardPost } from "@/db"
import { projectNestedBoardView } from "./nested-board-view"

function post(id: string, activityMs: number, streamIds: string[] = [`stream_${id}`]): CachedBoardPost {
  return {
    id,
    workspaceId: "ws_1",
    _lastActivityMs: activityMs,
    _cachedAt: activityMs,
    streamIds,
    conversation: { id, streamId: streamIds[0], lastActivityAt: new Date(activityMs).toISOString() },
    openingMessage: null,
    recentMessages: [],
    totalReplies: 0,
  } as unknown as CachedBoardPost
}

/** Parent map → the graph-only resolver shape `projectNestedBoardView` consumes. */
function parents(map: Record<string, string>): (id: string) => string | null {
  return (id) => map[id] ?? null
}

describe("projectNestedBoardView", () => {
  it("suppresses a child whose parent is present in the same list", () => {
    const posts = [post("parent", 300), post("child", 200)]
    const out = projectNestedBoardView(posts, parents({ child: "parent" }))
    expect(out.map((p) => p.conversation.id)).toEqual(["parent"])
  })

  it("keeps a child standalone when its parent is filtered out / inaccessible", () => {
    // "child"'s parent resolves to "parent", but "parent" isn't in the filtered list.
    const posts = [post("child", 200)]
    const out = projectNestedBoardView(posts, parents({ child: "parent" }))
    expect(out.map((p) => p.conversation.id)).toEqual(["child"])
  })

  it("folds a grandchild transitively to the nearest present ancestor", () => {
    // parent present, child present (suppressed), grandchild present → both fold into parent.
    const posts = [post("parent", 300), post("child", 250), post("grandchild", 200)]
    const out = projectNestedBoardView(posts, parents({ child: "parent", grandchild: "child" }))
    expect(out.map((p) => p.conversation.id)).toEqual(["parent"])
  })

  it("bumps a surviving parent to its folded child's later activity", () => {
    const posts = [post("parent", 300), post("child", 900)]
    const out = projectNestedBoardView(posts, parents({ child: "parent" }))
    expect(out.map((p) => p.conversation.id)).toEqual(["parent"])
    expect(out[0]._lastActivityMs).toBe(900)
    expect(Date.parse(out[0].conversation.lastActivityAt)).toBe(900)
  })

  it("terminates on a cyclic parent chain (no infinite walk)", () => {
    // The real resolver can't emit a cycle (thread hierarchy is a DAG, and it
    // guards `parent === self`); the walk's cycle guard is purely defensive.
    const posts = [post("a", 300), post("b", 200)]
    const out = projectNestedBoardView(posts, parents({ a: "b", b: "a" }))
    expect(Array.isArray(out)).toBe(true)
  })
})
