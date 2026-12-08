import { afterEach, describe, it, expect } from "vitest"
import { getOpenDocIds, registerOpenDoc, resetOpenDocsForTest } from "./open-docs"

describe("open docs", () => {
  afterEach(resetOpenDocsForTest)

  it("should keep a doc open until every pane showing it releases, in opening order", () => {
    const releaseTracker = registerOpenDoc("stream_tracker")
    const releaseChecklist = registerOpenDoc("stream_checklist")
    const releaseTrackerTab = registerOpenDoc("stream_tracker")

    releaseTracker()
    expect(getOpenDocIds()).toEqual(["stream_tracker", "stream_checklist"])

    releaseTrackerTab()
    expect(getOpenDocIds()).toEqual(["stream_checklist"])
    releaseChecklist()
    expect(getOpenDocIds()).toEqual([])
  })
})
