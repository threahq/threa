import { describe, it, expect, expectTypeOf } from "vitest"
import { isBoardFiltered, type BoardViewSelection } from "./filter-state"

const UNFILTERED: BoardViewSelection = {
  lens: "all",
  scopeStreamIds: [],
  scopeStreamTypes: [],
  scopeLabelIds: [],
  excludeStreamIds: [],
  excludeStreamTypes: [],
  excludeLabelIds: [],
}

describe("isBoardFiltered", () => {
  it("should judge the selection alone when called, with no viewer home to compare against", () => {
    expectTypeOf(isBoardFiltered).parameters.toEqualTypeOf<[BoardViewSelection]>()
  })

  it("should report filtered when the selection is a non-All home view", () => {
    expect({
      unfiltered: isBoardFiltered(UNFILTERED),
      mineLens: isBoardFiltered({ ...UNFILTERED, lens: "mine" }),
      savedViewScope: isBoardFiltered({ ...UNFILTERED, scopeLabelIds: ["label_1"] }),
      savedViewExclude: isBoardFiltered({ ...UNFILTERED, excludeStreamTypes: ["scratchpad"] }),
    }).toEqual({ unfiltered: false, mineLens: true, savedViewScope: true, savedViewExclude: true })
  })
})
