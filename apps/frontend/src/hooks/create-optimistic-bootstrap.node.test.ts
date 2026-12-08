import { describe, it, expect } from "vitest"
import { createOptimisticBootstrap } from "./create-optimistic-bootstrap"
import type { Stream } from "@threahq/types"

const mockStream: Stream = {
  id: "stream_01TEST",
  workspaceId: "ws_01TEST",
  slug: "test-stream",
  type: "scratchpad",
  displayName: "Test Stream",
  description: null,
  visibility: "private",
  companionMode: "on",
  companionPersonaId: null,
  parentStreamId: null,
  rootStreamId: null,
  createdBy: "member_01TEST",
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
  archivedAt: null,
}

describe("createOptimisticBootstrap", () => {
  it("should use temp_ prefix for event ID to enable WebSocket deduplication", () => {
    // This is critical - without temp_ prefix, the WebSocket handler cannot
    // dedupe by content matching, causing duplicate messages to appear
    const result = createOptimisticBootstrap({
      stream: mockStream,
      message: { id: "msg_01TEST", createdAt: "2024-01-01T00:00:00Z" },
      contentMarkdown: "Hello world",
    })

    expect(result.events[0].id).toMatch(/^temp_/)
  })

  it("should include a participation-only membership and a born-read frontier on the optimistic event", () => {
    const result = createOptimisticBootstrap({
      stream: mockStream,
      message: { id: "msg_01TEST", createdAt: "2024-01-01T00:00:00Z" },
      contentMarkdown: "Hello",
    })

    expect(result.membership).toEqual({
      streamId: mockStream.id,
      memberId: mockStream.createdBy,
      notificationLevel: null,
      joinedAt: "2024-01-01T00:00:00Z",
    })
    expect(result.members).toHaveLength(1)
    // The creator's own message is born-read.
    expect(result.readState).toEqual({
      lastReadEventId: result.events[0].id,
      lastReadSequence: "1",
      lastReadAt: "2024-01-01T00:00:00Z",
    })
  })
})
