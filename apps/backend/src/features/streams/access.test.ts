import { describe, expect, it, mock } from "bun:test"
import { sql } from "../../db"
import { resolveEffectiveAccessStreams, streamAccessPredicateSql } from "./access"
import { StreamRepository, type Stream } from "./repository"

function stream(id: string, workspaceId = "ws_1", rootStreamId: string | null = null): Stream {
  return {
    id,
    workspaceId,
    type: rootStreamId ? "thread" : "channel",
    displayName: null,
    slug: null,
    description: null,
    descriptionJson: null,
    visibility: "private",
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId,
    replyCount: 0,
    lastReplyAt: null,
    companionMode: "off",
    companionPersonaId: null,
    originWorkspaceId: null,
    createdBy: "usr_1",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    archivedAt: null,
    disconnectedAt: null,
  }
}

describe("resolveEffectiveAccessStreams", () => {
  it("enforces workspace, skips dangling roots, and preserves target order", async () => {
    const rootA = stream("stream_a")
    const rootB = stream("stream_b")
    const threadB = stream("thread_b", "ws_1", rootB.id)
    const dangling = stream("thread_missing", "ws_1", "stream_missing")
    const crossWorkspace = stream("stream_other", "ws_2")
    const findByIds = mock(async () => [rootA, rootB, crossWorkspace])
    const original = StreamRepository.findByIds
    StreamRepository.findByIds = findByIds

    try {
      const facts = await resolveEffectiveAccessStreams({} as any, "ws_1", [threadB, dangling, rootA, crossWorkspace])
      expect(facts.map(({ target, root }) => [target.id, root.id])).toEqual([
        [threadB.id, rootB.id],
        [rootA.id, rootA.id],
      ])
      expect(findByIds).toHaveBeenCalledWith({}, "ws_1", [rootB.id, "stream_missing", rootA.id, crossWorkspace.id])
    } finally {
      StreamRepository.findByIds = original
    }
  })
})

describe("streamAccessPredicateSql", () => {
  it("should throw when a correlated userId names an alias the browse or doc grant fragments bind", () => {
    const rejects = (column: string) => {
      try {
        streamAccessPredicateSql("ws_1", sql`${sql.raw(column)}`, "s.id")
        return false
      } catch {
        return true
      }
    }
    const columns = ["u.id", "wup.user_id", "sd.doc_id", "sd_m.author_id", "sd_s.created_by", "sd_root.created_by"]

    expect(Object.fromEntries([...columns, "reader.id"].map((column) => [column, rejects(column)]))).toEqual({
      "u.id": true,
      "wup.user_id": true,
      "sd.doc_id": true,
      "sd_m.author_id": true,
      "sd_s.created_by": true,
      "sd_root.created_by": true,
      "reader.id": false,
    })
  })
})
