import { beforeEach, describe, expect, it } from "vitest"
import { accountStorageKey } from "@/lib/account-storage"
import { clearBoardPlace, loadBoardPlace, saveBoardPlace, type BoardPlace } from "./place-storage"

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

    clearBoardPlace("ws_1", "page|all")
    expect(loadBoardPlace("ws_1", "page|all")).toBeNull()
    expect(loadBoardPlace("ws_1", "stream|all")).not.toBeNull()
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
