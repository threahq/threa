import { describe, it, expect } from "vitest"
import { StreamTypes } from "@threahq/types"
import { isPostableStream, newScratchpadModeOf, NEW_QUICK_NOTE, NEW_SCRATCHPAD } from "./board-post-target"

describe("newScratchpadModeOf", () => {
  it("maps New scratchpad to a companion-on scratchpad and New quick note to a companion-off one", () => {
    expect([newScratchpadModeOf(NEW_SCRATCHPAD), newScratchpadModeOf(NEW_QUICK_NOTE)]).toEqual(["on", "off"])
  })

  it("does not treat a stream id as a new scratchpad", () => {
    expect(newScratchpadModeOf("stream_abc")).toBeNull()
  })
})

describe("isPostableStream", () => {
  it("accepts scratchpads unless encrypted or archived", () => {
    expect([
      isPostableStream({ type: StreamTypes.SCRATCHPAD, archivedAt: null, e2eEnabled: false }),
      isPostableStream({ type: StreamTypes.SCRATCHPAD, archivedAt: null, e2eEnabled: true }),
      isPostableStream({ type: StreamTypes.SCRATCHPAD, archivedAt: "2026-01-01T00:00:00.000Z", e2eEnabled: false }),
    ]).toEqual([true, false, false])
  })

  it("rejects threads and system streams", () => {
    expect(isPostableStream({ type: StreamTypes.THREAD, archivedAt: null, e2eEnabled: false })).toBe(false)
    expect(isPostableStream({ type: StreamTypes.SYSTEM, archivedAt: null, e2eEnabled: false })).toBe(false)
  })
})
