import type { MemoExplorerDetail, MemoExplorerService } from "@threahq/memory"
import { describe, it, expect } from "bun:test"
import { createDescribeMemoTool } from "./describe-memo-tool"
import type { WorkspaceToolDeps } from "./tool-deps"

const toolOpts = { toolCallId: "test" }

function makeMemoExplorer(getById: MemoExplorerService["getById"]): MemoExplorerService {
  return { getById } as unknown as MemoExplorerService
}

function makeDeps(memoExplorer: MemoExplorerService): WorkspaceToolDeps {
  return {
    db: {} as WorkspaceToolDeps["db"],
    workspaceId: "workspace_test",
    accessibleStreamIds: ["stream_1", "stream_2"],
    invokingUserId: "usr_test",
    memoViewerUserId: undefined,
    memoAudience: { kind: "users", userIds: ["usr_test"] },
    peopleViewer: { kind: "user", userId: "usr_test" },
    searchService: {} as WorkspaceToolDeps["searchService"],
    storage: {} as WorkspaceToolDeps["storage"],
    attachmentService: {} as WorkspaceToolDeps["attachmentService"],
    memoExplorer,
  }
}

describe("describe_memo tool", () => {
  it("returns memo abstract + key points + source messages with the ids needed for pointer URLs", async () => {
    const detail: MemoExplorerDetail = {
      memo: {
        id: "memo_abc",
        workspaceId: "workspace_test",
        memoType: "message",
        sourceMessageId: null,
        sourceConversationId: null,
        title: "Deploy plan recap",
        abstract: "We agreed to ship Friday with feature flag default-off.",
        keyPoints: ["Ship Friday", "Flag default-off"],
        sourceMessageIds: ["msg_1", "msg_2"],
        participantIds: ["user_alice"],
        knowledgeType: "decision",
        tags: ["deploy"],
        parentMemoId: null,
        status: "active",
        version: 1,
        cardVersion: 1,
        revisionReason: null,
        authoredByKind: "pipeline",
        sourceSessionId: null,
        scope: "workspace",
        scopeUserId: null,
        originWorkspaceId: null,
        sharedRootStreamId: null,
        ownerUserId: null,
        dueAt: null,
        createdAt: new Date("2026-04-30T09:00:00Z"),
        updatedAt: new Date("2026-04-30T09:00:00Z"),
        sourceStreamIds: null,
        requiresBrowse: false,
        archivedAt: null,
        earliestSourceAt: null,
        latestSourceAt: null,
      },
      distance: 0,
      sourceStream: { id: "stream_1", type: "channel", name: "general" },
      rootStream: { id: "stream_1", type: "channel", name: "general" },
      successorMemoId: null,
      capturedByPersonaName: null,
      sourceMessages: [
        {
          id: "msg_1",
          streamId: "stream_1",
          streamName: "general",
          authorId: "user_alice",
          authorType: "user",
          authorName: "Alice",
          content: "Let's ship this Friday.",
          createdAt: new Date("2026-04-30T08:50:00Z"),
        },
        {
          id: "msg_2",
          streamId: "stream_1",
          streamName: "general",
          authorId: "user_alice",
          authorType: "user",
          authorName: "Alice",
          content: "Default-off, we'll flip after smoke tests.",
          createdAt: new Date("2026-04-30T08:55:00Z"),
        },
      ],
    }

    const memoExplorer = makeMemoExplorer(async () => detail)
    const tool = createDescribeMemoTool(makeDeps(memoExplorer))

    const { output, provenanceStreamIds } = await tool.config.execute({ memoId: "memo_abc" }, toolOpts)
    const parsed = JSON.parse(output)

    expect(provenanceStreamIds).toEqual(["stream_1"])

    expect(parsed.id).toBe("memo_abc")
    expect(parsed.title).toBe("Deploy plan recap")
    expect(parsed.abstract).toContain("Friday")
    expect(parsed.keyPoints).toEqual(["Ship Friday", "Flag default-off"])
    expect(parsed.tags).toEqual(["deploy"])
    expect(parsed.sourceStream).toEqual({ id: "stream_1", type: "channel", name: "general" })
    expect(parsed.sources).toHaveLength(2)
    expect(parsed.sources[0]).toMatchObject({
      messageId: "msg_1",
      streamId: "stream_1",
      authorId: "user_alice",
      authorType: "user",
      authorName: "Alice",
    })
    expect(parsed.sources[0].contentMarkdownPreview).toContain("Friday")
    expect(parsed.sources[0].createdAt).toBe("2026-04-30T08:50:00.000Z")
  })

  it("returns a not-found error when the explorer rejects the memo (out-of-scope or archived)", async () => {
    const memoExplorer = makeMemoExplorer(async () => null)
    const tool = createDescribeMemoTool(makeDeps(memoExplorer))

    const { output, provenanceStreamIds } = await tool.config.execute({ memoId: "memo_inaccessible" }, toolOpts)
    const parsed = JSON.parse(output)

    expect(provenanceStreamIds).toBeUndefined()

    expect(parsed.error).toContain("not found")
    expect(parsed.memoId).toBe("memo_inaccessible")
  })

  it("should report the memo's recorded source streams and its source messages' streams as provenance when the memo carries them", async () => {
    const detail = {
      memo: { status: "active", sourceStreamIds: ["stream_9", "stream_3"] },
      sourceStream: { id: "stream_1", type: "channel", name: "general" },
      rootStream: null,
      sourceMessages: [
        { id: "msg_1", streamId: "stream_thread", content: "hi", createdAt: new Date("2026-04-30T08:50:00Z") },
      ],
    } as unknown as MemoExplorerDetail
    const tool = createDescribeMemoTool(makeDeps(makeMemoExplorer(async () => detail)))

    const { provenanceStreamIds } = await tool.config.execute({ memoId: "memo_agent" }, toolOpts)

    expect(provenanceStreamIds).toEqual(["stream_9", "stream_3", "stream_thread"])
  })
})
