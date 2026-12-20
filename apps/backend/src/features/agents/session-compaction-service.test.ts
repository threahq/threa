import { describe, expect, it } from "bun:test"
import { selectCompactionCut } from "./session-compaction-service"

describe("selectCompactionCut", () => {
  it("should compact nothing when the replay fits the budget", () => {
    expect(selectCompactionCut({ summaryChars: 100, sessionChars: [300, 300, 300], budgetChars: 1_000 })).toBe(0)
  })

  it("should keep the newest sessions that fit the verbatim share and compact the older ones when over budget", () => {
    expect(selectCompactionCut({ summaryChars: 0, sessionChars: [400, 300, 200, 150, 200], budgetChars: 1_000 })).toBe(
      3
    )
  })

  it("should count the previous summary towards the budget when deciding to compact", () => {
    expect(selectCompactionCut({ summaryChars: 300, sessionChars: [300, 300, 200], budgetChars: 1_000 })).toBe(2)
  })

  it("should keep the newest session verbatim even when it alone exceeds the verbatim share", () => {
    expect(selectCompactionCut({ summaryChars: 0, sessionChars: [300, 900], budgetChars: 1_000 })).toBe(1)
  })

  it("should compact nothing when only the newest session is left after the summary", () => {
    expect(selectCompactionCut({ summaryChars: 500, sessionChars: [900], budgetChars: 1_000 })).toBe(0)
  })
})
