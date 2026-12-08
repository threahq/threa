import { describe, expect, it, spyOn } from "bun:test"
import { findThreadAnchorContext } from "./thread-anchor-context"
import { StreamEventRepository } from "../streams"

const querier = {} as never

function makeStream(overrides: Record<string, unknown> = {}): any {
  return {
    id: "stream_thread",
    workspaceId: "ws_1",
    type: "thread",
    parentStreamId: "stream_parent",
    parentAnchorId: null,
    parentMessageId: null,
    rootStreamId: "stream_parent",
    ...overrides,
  }
}

describe("findThreadAnchorContext", () => {
  it("synthesizes a delegation card anchor into terse message-shaped context", async () => {
    const eventFindById = spyOn(StreamEventRepository, "findById").mockResolvedValue({
      id: "event_dlg",
      streamId: "stream_parent",
      sequence: 7n,
      eventType: "delegation:created",
      actorId: "usr_author",
      actorType: "user",
      createdAt: new Date(),
      payload: { delegationId: "dlg_1", title: "Ship the thing", brief: "do X then Y", contextRefs: [] },
    } as never)

    const result = await findThreadAnchorContext(querier, makeStream({ parentAnchorId: "event_dlg" }))

    expect(eventFindById).toHaveBeenCalledWith(querier, "ws_1", "event_dlg")
    expect(result).not.toBeNull()
    expect(result!.id).toBe("event_dlg")
    expect(result!.authorId).toBe("usr_author")
    expect(result!.contentMarkdown).toContain("Ship the thing")
    expect(result!.contentMarkdown).toContain("do X then Y")
    eventFindById.mockRestore()
  })

  it("returns null for an event anchor that isn't a serializable card", async () => {
    const eventFindById = spyOn(StreamEventRepository, "findById").mockResolvedValue({
      id: "event_x",
      streamId: "stream_parent",
      sequence: 1n,
      eventType: "member_joined",
      actorId: "usr_a",
      actorType: "user",
      createdAt: new Date(),
      payload: {},
    } as never)

    const result = await findThreadAnchorContext(querier, makeStream({ parentAnchorId: "event_x" }))

    expect(result).toBeNull()
    eventFindById.mockRestore()
  })
})
