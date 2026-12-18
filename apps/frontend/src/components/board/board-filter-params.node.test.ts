import { describe, expect, it } from "vitest"
import {
  clearAxisSearch,
  clearFiltersSearch,
  parseIdListParam,
  parseTypeListParam,
  removeAxisValueSearch,
  toggleInclude,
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
    expect(clearAxisSearch("?in=a", "in")).toBe("?lens=all")
    expect(clearAxisSearch("?lens=mine&in=a", "in")).toBe("?lens=mine")
  })
})
