import { describe, it, expect } from "vitest"
import { StreamTypes } from "@threahq/types"
import type { CachedBoardPost, CachedStream } from "@/db"
import type { RenderableMessage } from "@/components/message/message-item"
import {
  deriveBranchConversations,
  collectBranchThreadStreamIds,
  branchParentConversationId,
  buildConversationGraph,
  type StreamStructuralIndex,
} from "./use-conversation-graph"

function stream(id: string, type: string, parentMessageId: string | null = null): CachedStream {
  return {
    id,
    workspaceId: "ws_1",
    type,
    parentStreamId: null,
    parentMessageId,
    rootStreamId: type === StreamTypes.THREAD ? "root" : null,
  } as CachedStream
}

function post(
  id: string,
  anchorStreamId: string,
  messageIds: string[],
  topicSummary: string | null,
  parentConversationId: string | null = null
): CachedBoardPost {
  return {
    id,
    workspaceId: "ws_1",
    conversation: { id, streamId: anchorStreamId, messageIds, topicSummary, parentConversationId },
    rootStreamId: "root",
  } as unknown as CachedBoardPost
}

function fixtures(streams: CachedStream[], posts: CachedBoardPost[]) {
  const index: StreamStructuralIndex = {
    streamsById: new Map(streams.map((s) => [s.id, s])),
    threadsByAnchorId: new Map(
      streams.filter((s) => s.type === StreamTypes.THREAD && s.parentMessageId).map((s) => [s.parentMessageId!, s])
    ),
  }
  return { index, graph: buildConversationGraph(posts) }
}

const resolveEmpty = () => ({ messages: [] as RenderableMessage[], hiddenCount: 0 })

describe("deriveBranchConversations", () => {
  const streams = [
    stream("root", StreamTypes.CHANNEL),
    stream("t1", StreamTypes.THREAD, "m1"),
    stream("t2", StreamTypes.THREAD, "c1"),
    stream("t3", StreamTypes.THREAD, "g1"),
  ]
  const posts = [
    post("conv_root", "root", ["m1"], "Root topic"),
    post("conv_child", "t1", ["c1"], "Child topic"),
    post("conv_grand", "t2", ["g1"], "Grand topic"),
    post("conv_great", "t3", ["gg1"], "Great topic"),
  ]

  it("discovers branches recursively with normalized depth, capping visible depth at 2", () => {
    const { index, graph } = fixtures(streams, posts)
    const branches = deriveBranchConversations({
      conversationId: "conv_root",
      memberMessageIds: ["m1"],
      index,
      graph,
      resolveMessages: resolveEmpty,
    })
    expect(branches).toHaveLength(1)
    const child = branches[0]
    expect(child).toMatchObject({
      conversationId: "conv_child",
      threadStreamId: "t1",
      forkMessageId: "m1",
      title: "Child topic",
      displayDepth: 1,
      overflow: false,
    })
    const grand = child.children[0]
    expect(grand).toMatchObject({ conversationId: "conv_grand", displayDepth: 2, forkMessageId: "c1" })
    expect(grand.children).toEqual([])
    expect(grand.overflow).toBe(true)
  })

  it("nests a card-anchored branch the message-keyed index cannot see, and subscribes to it", () => {
    const withCard = [...streams, stream("t_sub", StreamTypes.THREAD, "event_card")]
    const withSub = [...posts, post("conv_sub", "t_sub", ["s1"], "Second opinion", "conv_root")]
    const { index, graph } = fixtures(withCard, withSub)

    const branches = deriveBranchConversations({
      conversationId: "conv_root",
      memberMessageIds: ["m1"],
      index,
      graph,
      resolveMessages: resolveEmpty,
    })

    expect(branches.map((b) => b.conversationId).sort()).toEqual(["conv_child", "conv_sub"])
    expect(branches.find((b) => b.conversationId === "conv_sub")).toMatchObject({
      threadStreamId: "t_sub",
      forkMessageId: "event_card",
      title: "Second opinion",
      displayDepth: 1,
      overflow: false,
    })
    expect(branchParentConversationId("conv_sub", index, graph)).toBe("conv_root")
    expect(
      collectBranchThreadStreamIds({ conversationId: "conv_root", memberMessageIds: ["m1"], index, graph })
    ).toContain("t_sub")
  })

  it("skips threads the parent conversation itself occupies (soft/spanning render inline)", () => {
    const { index, graph } = fixtures(streams, posts)
    const branches = deriveBranchConversations({
      conversationId: "conv_root",
      memberMessageIds: ["m1"],
      index,
      graph,
      resolveMessages: resolveEmpty,
      excludeThreadStreamIds: new Set(["t1"]),
    })
    expect(branches).toEqual([])
  })
})

describe("branchParentConversationId", () => {
  it("resolves the parent conversation a branch's anchor thread forks off", () => {
    const streams = [stream("root", StreamTypes.CHANNEL), stream("t1", StreamTypes.THREAD, "m1")]
    const posts = [post("conv_root", "root", ["m1"], null), post("conv_child", "t1", ["c1"], null)]
    const { index, graph } = fixtures(streams, posts)
    expect(branchParentConversationId("conv_child", index, graph)).toBe("conv_root")
    expect(branchParentConversationId("conv_root", index, graph)).toBeNull()
    const emptied = posts.map((p) => (p.id === "conv_root" ? post("conv_root", "root", [], null) : p))
    const f2 = fixtures(streams, emptied)
    expect(branchParentConversationId("conv_child", f2.index, f2.graph)).toBeNull()
  })

  it("nests a card-anchored thread through the parent the server wrote down", () => {
    const streams = [stream("root", StreamTypes.CHANNEL), stream("t_sub", StreamTypes.THREAD, "event_card")]
    const derived = [post("conv_root", "root", ["m1"], null), post("conv_sub", "t_sub", ["c1"], null)]
    const withoutStored = fixtures(streams, derived)
    expect(branchParentConversationId("conv_sub", withoutStored.index, withoutStored.graph)).toBeNull()

    const stored = fixtures(streams, [derived[0], post("conv_sub", "t_sub", ["c1"], null, "conv_root")])
    expect(branchParentConversationId("conv_sub", stored.index, stored.graph)).toBe("conv_root")
  })
})
