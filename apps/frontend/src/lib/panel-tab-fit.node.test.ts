import { describe, expect, it } from "vitest"
import { fitPanelTabs, MIN_TAB_WIDTH, MORE_TABS_WIDTH, splitVisibleTabs } from "./panel-tab-fit"

describe("fitPanelTabs", () => {
  const active = 180
  const three = active + 2 * MIN_TAB_WIDTH

  it("should fold the labels before any tab", () => {
    expect(fitPanelTabs(three + 59, 3, active, 60)).toEqual({ labels: false, visible: 3, compact: false })
    expect(fitPanelTabs(three, 3, active, 60)).toEqual({ labels: false, visible: 3, compact: false })
  })

  it("should fold as many trailing tabs as the room needs once every tab is at its minimum", () => {
    expect(fitPanelTabs(3 * MIN_TAB_WIDTH - 1, 3, active, 60)).toEqual({ labels: false, visible: 2, compact: false })
    expect(fitPanelTabs(3 * MIN_TAB_WIDTH + MORE_TABS_WIDTH, 6, active, 60)).toEqual({
      labels: false,
      visible: 3,
      compact: false,
    })
    expect(fitPanelTabs(3 * MIN_TAB_WIDTH + MORE_TABS_WIDTH - 1, 6, active, 60)).toEqual({
      labels: false,
      visible: 2,
      compact: false,
    })
  })

  it("should keep the tab on show however narrow the row gets", () => {
    expect(fitPanelTabs(40, 5, active, 60)).toEqual({ labels: false, visible: 1, compact: true })
  })
})

describe("splitVisibleTabs", () => {
  const ids = ["a", "b", "c", "d"]

  it("should swap the tab on show into the last visible slot when it would fold", () => {
    expect(splitVisibleTabs(ids, "d", 2)).toEqual({ shown: ["a", "d"], folded: ["b", "c"] })
  })
})
