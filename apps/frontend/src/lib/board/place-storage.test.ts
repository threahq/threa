import { beforeEach, describe, expect, it } from "vitest"
import { accountStorageKey } from "@/lib/account-storage"
import { UNFILTERED_BOARD, boardViewKey } from "./filter-state"
import { clearUnfilteredBoardPlaces, loadBoardPlace, saveBoardPlace, type BoardPlace } from "./place-storage"

const place: BoardPlace = {
  cards: [{ id: "conv_1", placedMs: 500, offsetPx: 42 }],
  settledMs: 900,
  unseen: ["conv_2"],
  unseenDismissed: true,
}

beforeEach(() => localStorage.clear())

describe("board place storage", () => {
  it("keeps one place per view and workspace", () => {
    saveBoardPlace("ws_1", "page|all", place)
    saveBoardPlace("ws_1", "stream|all", { ...place, settledMs: 1 })
    expect(loadBoardPlace("ws_1", "page|all")).toEqual(place)
    expect(loadBoardPlace("ws_1", "stream|all")).toEqual({ ...place, settledMs: 1 })
    expect(loadBoardPlace("ws_2", "page|all")).toBeNull()
  })

  it("forgets the place in every unfiltered page view of one workspace, and no other", () => {
    const all = boardViewKey("page", UNFILTERED_BOARD)
    const mineArchived = boardViewKey("page", { ...UNFILTERED_BOARD, lens: "mine", showArchived: true })
    const scoped = boardViewKey("page", { ...UNFILTERED_BOARD, scopeStreamIds: ["stream_1"] })
    const stream = boardViewKey("stream", UNFILTERED_BOARD)
    for (const view of [all, mineArchived, scoped, stream]) saveBoardPlace("ws_1", view, place)
    saveBoardPlace("ws_2", all, place)

    clearUnfilteredBoardPlaces("ws_1")

    expect([all, mineArchived].map((view) => loadBoardPlace("ws_1", view))).toEqual([null, null])
    expect([scoped, stream].map((view) => loadBoardPlace("ws_1", view))).toEqual([place, place])
    expect(loadBoardPlace("ws_2", all)).toEqual(place)
  })

  it("bounds what one view may store", () => {
    saveBoardPlace("ws_1", "view", {
      ...place,
      cards: Array.from({ length: 30 }, (_, n) => ({ id: `conv_${n}`, placedMs: n, offsetPx: n })),
      unseen: Array.from({ length: 500 }, (_, n) => `conv_${n}`),
    })
    const stored = loadBoardPlace("ws_1", "view")
    expect([stored?.cards.length, stored?.unseen.length]).toEqual([10, 200])
  })

  it("opens a view at the top when what is stored cannot be read", () => {
    const key = accountStorageKey("board-places") as string
    localStorage.setItem(key, "{")
    expect(loadBoardPlace("ws_1", "view")).toBeNull()
    localStorage.setItem(key, JSON.stringify({ "ws_1/view": { ...place, cards: [{ id: "conv_1" }], at: 1 } }))
    expect(loadBoardPlace("ws_1", "view")).toBeNull()
  })
})
