import { describe, expect, it } from "vitest"
import type { BoardView } from "@threahq/types"
import { boardHomeHref } from "@/components/board/board-saved-views"

const WS = "ws_1"

function view(overrides: Partial<BoardView> = {}): BoardView {
  return {
    id: "bview_1",
    name: "Channels, mine",
    baseLens: "mine",
    scopeStreamIds: [],
    scopeStreamTypes: ["channel"],
    scopeLabelIds: [],
    excludeStreamIds: [],
    excludeStreamTypes: [],
    excludeLabelIds: [],
    sortOrder: 0,
    ...overrides,
  }
}

describe("boardHomeHref", () => {
  it("expands the default view to its canonical query URL", () => {
    expect(boardHomeHref(WS, "bview_1", [view()], "all")).toBe(`/w/${WS}/board?lens=mine&is=channel`)
  })

  it("falls back to the home lens when the default id no longer resolves", () => {
    expect(boardHomeHref(WS, "bview_gone", [view()], "all")).toBe(`/w/${WS}/board?lens=all`)
  })

  it("targets `all` for a view stored under a retired lens — the API normalizes it at the read boundary", () => {
    const legacy = view({ id: "bview_legacy", baseLens: "all", scopeStreamTypes: [] })
    expect(boardHomeHref(WS, "bview_legacy", [legacy], "all")).toBe(`/w/${WS}/board?lens=all`)
  })
})
