import { describe, it, expect } from "vitest"
import { StreamTypes } from "@threahq/types"
import { isPostableStream, targetForValue, NEW_SCRATCHPAD } from "./board-post-target"

describe("targetForValue", () => {
  it("maps the New-scratchpad sentinel to a companion-on scratchpad target", () => {
    expect(targetForValue(NEW_SCRATCHPAD)).toEqual({ type: "newScratchpad", companionMode: "on" })
  })

  it("maps a stream id to a stream target", () => {
    expect(targetForValue("stream_abc")).toEqual({ type: "stream", streamId: "stream_abc" })
  })
})

describe("isPostableStream", () => {
  it("rejects scratchpads, threads, and system streams (not authored-into surfaces)", () => {
    expect(isPostableStream({ type: StreamTypes.SCRATCHPAD, archivedAt: null, e2eEnabled: false })).toBe(false)
    expect(isPostableStream({ type: StreamTypes.THREAD, archivedAt: null, e2eEnabled: false })).toBe(false)
    expect(isPostableStream({ type: StreamTypes.SYSTEM, archivedAt: null, e2eEnabled: false })).toBe(false)
  })
})
