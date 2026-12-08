import { describe, it, expect, beforeEach } from "vitest"
import { readTargetMru, pushTargetMru, readDraftTarget, writeDraftTarget } from "./board-target-store"

const WS = "workspace_1"

beforeEach(() => {
  localStorage.clear()
})

describe("board draft target", () => {
  it("returns empty when nothing is stored, round-trips a value, and clears on empty", () => {
    expect(readDraftTarget(WS)).toBe("")
    writeDraftTarget(WS, "stream_design")
    expect(readDraftTarget(WS)).toBe("stream_design")
    writeDraftTarget(WS, "")
    expect(readDraftTarget(WS)).toBe("")
  })
})

describe("board target MRU", () => {
  it("promotes newest to the front and dedups", () => {
    pushTargetMru(WS, "stream_a")
    pushTargetMru(WS, "stream_b")
    pushTargetMru(WS, "stream_a")
    expect(readTargetMru(WS)).toEqual(["stream_a", "stream_b"])
  })
})
