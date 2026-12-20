import { describe, expect, test, mock } from "bun:test"
import { createWorkspaceResearchTool } from "./workspace-research-tool"
import type { WorkspaceAgentResult } from "../researcher"

const baseResult: WorkspaceAgentResult = {
  retrievedContext: "## Retrieved Knowledge\nUseful workspace details.",
  sources: [
    {
      type: "workspace" as const,
      title: "Design Notes",
      url: "/w/ws_1/streams/stream_1?message=msg_1",
      snippet: "Important prior decision",
    },
  ],
  memos: [
    {
      memo: {} as unknown as import("@threahq/memory").Memo,
      distance: 0.1,
      sourceStream: null,
    },
  ],
  messages: [],
  attachments: [],
  substeps: [
    { text: "Planning queries…", at: "2026-04-10T12:00:00.000Z" },
    { text: "Searching memos, messages, and attachments…", at: "2026-04-10T12:00:01.000Z" },
  ],
}

describe("workspace_research tool", () => {
  test("should pass query + opts to workspace agent and return structured AgentToolResult", async () => {
    const runWorkspaceAgent = mock(async (_query: string, _opts: unknown) => baseResult)

    const tool = createWorkspaceResearchTool({ runWorkspaceAgent })
    const onProgress = mock((_s: string) => {})
    const controller = new AbortController()
    const result = await tool.config.execute(
      { query: "What were the design decisions?" },
      { toolCallId: "test", onProgress, signal: controller.signal }
    )

    expect(runWorkspaceAgent).toHaveBeenCalledTimes(1)
    const [calledQuery, calledOpts] = runWorkspaceAgent.mock.calls[0] ?? []
    expect(calledQuery).toBe("What were the design decisions?")
    expect(calledOpts).toMatchObject({
      signal: controller.signal,
    })
    expect(typeof (calledOpts as { deadlineAt: number }).deadlineAt).toBe("number")

    const status = JSON.parse(result.output)
    expect(status).toMatchObject({
      status: "ok",
      partial: false,
      partialReason: null,
      contextAdded: true,
      findings: "in the message after this tool result, under the Retrieved Knowledge heading",
      sourceCount: 1,
      memoCount: 1,
      messageCount: 0,
      attachmentCount: 0,
    })
    expect(Array.isArray(status.substeps)).toBe(true)
    expect(status.substeps).toHaveLength(2)

    expect(result.sources).toEqual([
      {
        title: "Design Notes",
        url: "/w/ws_1/streams/stream_1?message=msg_1",
        type: "workspace",
        snippet: "Important prior decision",
      },
    ])

    expect(result.findings).toBe("## Retrieved Knowledge\nUseful workspace details.")
  })

  test("should report the streams of found memos, messages, quoted sources and attachments as provenance when research completes", async () => {
    const runWorkspaceAgent = mock(
      async (): Promise<WorkspaceAgentResult> => ({
        ...baseResult,
        memos: [
          {
            memo: { sourceStreamIds: ["stream_a", "stream_b"] } as unknown as import("@threahq/memory").Memo,
            distance: 0.1,
            sourceStream: { id: "stream_capture", type: "channel", name: null },
          },
          {
            memo: { sourceStreamIds: null } as unknown as import("@threahq/memory").Memo,
            distance: 0.2,
            sourceStream: { id: "stream_legacy", type: "channel", name: null },
          },
        ],
        messages: [
          {
            id: "msg_1",
            streamId: "stream_c",
            quoteStreamIds: ["stream_quoted"],
          } as unknown as WorkspaceAgentResult["messages"][number],
        ],
        attachments: [
          { id: "att_1", streamId: "stream_d" } as unknown as NonNullable<WorkspaceAgentResult["attachments"]>[number],
          { id: "att_2", streamId: null } as unknown as NonNullable<WorkspaceAgentResult["attachments"]>[number],
        ],
      })
    )

    const tool = createWorkspaceResearchTool({ runWorkspaceAgent })
    const result = await tool.config.execute({ query: "q" }, { toolCallId: "test" })

    expect(result.provenanceStreamIds).toEqual([
      "stream_a",
      "stream_b",
      "stream_legacy",
      "stream_c",
      "stream_quoted",
      "stream_d",
    ])
  })
})
