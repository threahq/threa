import { describe, expect, it } from "vitest"
import { MAX_BOARD_SCOPE_STREAMS } from "@threahq/types"
import {
  clearAxisSearch,
  clearFiltersSearch,
  focusScopeSearch,
  parseIdListParam,
  parseTypeListParam,
  removeAxisValueSearch,
  scopeAllSearch,
  toggleInclude,
  toggleIncludeSearch,
} from "./board-filter-params"

describe("clearFiltersSearch", () => {
  it("strips every filter param, resets the lens to all, and keeps unrelated URL state", () => {
    const search = "?lens=active&in=a,b&not-in=c&is=dm&not-is=system&label=l1&not-label=l2&panel=conv_1"
    expect(clearFiltersSearch(search)).toBe("?lens=all&panel=conv_1")
  })
})

describe("parseIdListParam", () => {
  it("splits, trims, dedupes, and preserves order", () => {
    expect(parseIdListParam(" a , b,a,,c ")).toEqual(["a", "b", "c"])
  })
})

describe("parseTypeListParam", () => {
  it("keeps only the board's root grains — `thread` and junk drop silently", () => {
    expect(parseTypeListParam("dm,thread,channel,bogus")).toEqual(["dm", "channel"])
  })
})

describe("toggleInclude / toggleExclude", () => {
  it("adds to include and removes the same id from exclude", () => {
    expect(toggleInclude("a", [], ["a", "b"])).toEqual({ include: ["a"], exclude: ["b"] })
  })
})

describe("focusScopeSearch", () => {
  it("replaces the whole `in` scope with the clicked stream, preserving other axes", () => {
    const next = focusScopeSearch("?in=a,b&is=dm&label=l1&panel=conv_1", "c")
    const params = new URLSearchParams(next)
    expect(params.get("in")).toBe("c")
    expect(params.get("is")).toBe("dm")
    expect(params.get("label")).toBe("l1")
    expect(params.get("panel")).toBe("conv_1")
  })
})

describe("toggleIncludeSearch / toggleExcludeSearch", () => {
  it("no-ops a new include past MAX_BOARD_SCOPE_STREAMS but still toggles an existing id off", () => {
    const ids = Array.from({ length: MAX_BOARD_SCOPE_STREAMS }, (_, i) => `s${i}`)
    const search = `?in=${ids.join(",")}`
    expect(new URLSearchParams(toggleIncludeSearch(search, "overflow")).get("in")).toBe(ids.join(","))
    expect(new URLSearchParams(toggleIncludeSearch(search, ids[0])).get("in")).toBe(ids.slice(1).join(","))
  })
})

describe("scopeAllSearch", () => {
  it("caps at MAX_BOARD_SCOPE_STREAMS, keeping the first ids", () => {
    const ids = Array.from({ length: MAX_BOARD_SCOPE_STREAMS + 5 }, (_, i) => `s${i}`)
    const kept = ids.slice(0, MAX_BOARD_SCOPE_STREAMS)
    expect(new URLSearchParams(scopeAllSearch("", ids)).get("in")).toBe(kept.join(","))
  })
})

describe("removeAxisValueSearch", () => {
  it("drops one value from a list param and keeps the others and unrelated params", () => {
    expect(removeAxisValueSearch("?in=a,b,c&is=dm", "in", "b")).toBe("?in=a%2Cc&is=dm")
    expect(removeAxisValueSearch("?not-label=l1&panel=x", "not-label", "l1")).toBe("?panel=x")
  })
})

describe("drafts filter", () => {
  it("is swept by clearFiltersSearch", () => {
    expect(clearFiltersSearch("?lens=mine&drafts=true&panel=x")).toBe("?lens=all&panel=x")
  })
})

describe("clearAxisSearch", () => {
  it("never yields a bare search — clearing the last axis pins an explicit lens", () => {
    // An empty search is the board's home-redirect alias; a saved home would
    // teleport the user instead of showing the unfiltered board.
    expect(clearAxisSearch("?in=a", "in")).toBe("?lens=all")
    expect(clearAxisSearch("?lens=mine&in=a", "in")).toBe("?lens=mine")
  })
})
