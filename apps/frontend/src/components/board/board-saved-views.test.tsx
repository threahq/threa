import { describe, it, expect } from "vitest"
import type { BoardView } from "@threahq/types"
import { savedViewHref, isViewActive, type BoardViewSelection } from "./board-saved-views"

const view = (over: Partial<BoardView> = {}): BoardView => ({
  id: "boardview_1",
  name: "Design work",
  baseLens: "mine",
  scopeStreamIds: ["stream_1"],
  scopeStreamTypes: [],
  scopeLabelIds: [],
  excludeStreamIds: [],
  excludeStreamTypes: [],
  excludeLabelIds: [],
  sortOrder: 0,
  ...over,
})

describe("isViewActive", () => {
  const selection = (over: Partial<BoardViewSelection> = {}): BoardViewSelection => ({
    lens: "mine",
    scopeStreamIds: ["stream_1"],
    scopeStreamTypes: [],
    scopeLabelIds: [],
    excludeStreamIds: [],
    excludeStreamTypes: [],
    excludeLabelIds: [],
    ...over,
  })

  it("matches when the lens and every filter axis agree, order-independent", () => {
    expect(isViewActive(view({ scopeStreamIds: ["a", "b"] }), selection({ scopeStreamIds: ["b", "a"] }))).toBe(true)
  })

  it("is inactive when a filter axis differs", () => {
    expect(isViewActive(view(), selection({ scopeStreamIds: ["stream_2"] }))).toBe(false)
    expect(isViewActive(view(), selection({ excludeStreamTypes: ["system"] }))).toBe(false)
  })
})

describe("savedViewHref", () => {
  it("expands the exclude and label axes into their params", () => {
    const href = savedViewHref(
      "ws_1",
      view({
        baseLens: "all",
        scopeStreamIds: [],
        scopeLabelIds: ["label_a"],
        excludeStreamIds: ["s9"],
        excludeStreamTypes: ["system"],
        excludeLabelIds: ["label_b"],
      })
    )
    const url = new URL(href, "http://x")
    expect(url.pathname).toBe("/w/ws_1/board")
    expect(url.searchParams.get("lens")).toBe("all")
    expect(url.searchParams.get("label")).toBe("label_a")
    expect(url.searchParams.get("not-in")).toBe("s9")
    expect(url.searchParams.get("not-is")).toBe("system")
    expect(url.searchParams.get("not-label")).toBe("label_b")
  })
})
