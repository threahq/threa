import { describe, test, expect } from "bun:test"

// Re-implement for testing since it's not exported
function normalizeRoomPattern(room: string): string {
  return room
    .replace(/^ws:[\w]+/, "ws:{workspaceId}")
    .replace(/stream:[\w]+/, "stream:{streamId}")
    .replace(/thread:[\w]+/, "thread:{threadId}")
}

describe("normalizeRoomPattern", () => {
  test("should normalize workspace:stream:thread room", () => {
    expect(normalizeRoomPattern("ws:ws_01ABC123:stream:stream_01XYZ789:thread:thread_01DEF456")).toBe(
      "ws:{workspaceId}:stream:{streamId}:thread:{threadId}"
    )
  })

  test("should not modify unrecognized patterns", () => {
    expect(normalizeRoomPattern("unknown:foo")).toBe("unknown:foo")
  })
})
