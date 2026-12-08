import { describe, test, expect } from "vitest"
import { getStreamName, streamFallbackLabel } from "@/lib/streams"

describe("getStreamName", () => {
  test("should return pre-resolved displayName for DMs", () => {
    expect(getStreamName({ type: "dm", slug: null, displayName: "Max and Sam" })).toBe("Max and Sam")
  })
})

describe("streamFallbackLabel", () => {
  test("should return context-appropriate labels for DMs", () => {
    expect(streamFallbackLabel("dm", "sidebar")).toBe("Direct message")
    expect(streamFallbackLabel("dm", "activity")).toBe("a conversation")
    expect(streamFallbackLabel("dm", "breadcrumb")).toBe("DM")
  })
})
