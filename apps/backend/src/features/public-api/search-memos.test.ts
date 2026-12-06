import { describe, expect, it, mock } from "bun:test"
import type { Request, Response } from "express"
import type { MemoExplorerResult, MemoExplorerService } from "@threahq/memory"
import { createPublicApiHandlers, type PublicApiDeps } from "./handlers"

function createResponse(): { res: Response; getBody: () => unknown } {
  let body: unknown
  const res = { locals: {} } as Response
  res.json = mock((payload: unknown) => {
    body = payload
    return res
  }) as unknown as Response["json"]
  return { res, getBody: () => body }
}

const actionItem = {
  memo: {
    id: "memo_1",
    workspaceId: "ws_1",
    memoType: "conversation",
    sourceMessageId: null,
    sourceConversationId: "conv_1",
    title: "Ada sends the signed contract",
    abstract: "Ada sends the signed contract to the vendor.",
    keyPoints: [],
    sourceMessageIds: ["msg_1"],
    participantIds: ["usr_ada"],
    knowledgeType: "action_item",
    tags: [],
    parentMemoId: null,
    status: "active",
    version: 1,
    cardVersion: 1,
    revisionReason: null,
    authoredByKind: "pipeline",
    sourceSessionId: null,
    sourceStreamIds: null,
    requiresBrowse: false,
    scope: "workspace",
    scopeUserId: null,
    originWorkspaceId: null,
    sharedRootStreamId: null,
    ownerUserId: "usr_ada",
    dueAt: new Date("2026-03-13T22:59:59.000Z"),
    createdAt: new Date("2026-03-02T10:00:00.000Z"),
    updatedAt: new Date("2026-03-02T10:00:00.000Z"),
    archivedAt: null,
    earliestSourceAt: new Date("2026-03-02T09:00:00.000Z"),
    latestSourceAt: new Date("2026-03-02T09:00:00.000Z"),
  },
  distance: 0,
  sourceStream: { id: "stream_public", type: "channel", name: "general" },
  rootStream: { id: "stream_public", type: "channel", name: "general" },
} satisfies MemoExplorerResult

function createHandlers(search: MemoExplorerService["search"]) {
  const deps: PublicApiDeps = {
    eventService: {} as PublicApiDeps["eventService"],
    streamService: {} as PublicApiDeps["streamService"],
    searchService: {} as PublicApiDeps["searchService"],
    memoExplorerService: { search } as unknown as PublicApiDeps["memoExplorerService"],
    preparedRecall: {} as PublicApiDeps["preparedRecall"],
    attachmentService: {} as PublicApiDeps["attachmentService"],
    botChannelService: {
      getAccessibleStreamIdsForBot: mock(() => Promise.resolve(["stream_public"])),
    } as unknown as PublicApiDeps["botChannelService"],
    botRuntimeService: {} as PublicApiDeps["botRuntimeService"],
    labelService: {} as PublicApiDeps["labelService"],
    labelAssignmentService: {} as PublicApiDeps["labelAssignmentService"],
    pool: {} as PublicApiDeps["pool"],
    io: {} as PublicApiDeps["io"],
  }
  return createPublicApiHandlers(deps)
}

describe("searchMemos", () => {
  it("narrows to the owner it is given and returns each memo's owner and due date", async () => {
    const search = mock<MemoExplorerService["search"]>(() => Promise.resolve([actionItem]))
    const { res, getBody } = createResponse()

    await createHandlers(search).searchMemos(
      { workspaceId: "ws_1", body: { ownerUserId: "usr_ada" }, botApiKey: { botId: "bot_1" } } as unknown as Request,
      res
    )

    expect({
      filters: search.mock.calls[0]?.[0].filters,
      memo: (getBody() as { data: Array<{ memo: Record<string, unknown> }> }).data[0]?.memo,
    }).toEqual({
      filters: {
        streamIds: undefined,
        memoTypes: undefined,
        knowledgeTypes: undefined,
        tags: undefined,
        scope: undefined,
        before: undefined,
        after: undefined,
        ownerUserId: "usr_ada",
      },
      memo: expect.objectContaining({ ownerUserId: "usr_ada", dueAt: "2026-03-13T22:59:59.000Z" }),
    })
  })

  it("rejects an empty owner before searching", async () => {
    const search = mock<MemoExplorerService["search"]>(() => Promise.resolve([]))

    await expect(
      createHandlers(search).searchMemos(
        { workspaceId: "ws_1", body: { ownerUserId: "" }, botApiKey: { botId: "bot_1" } } as unknown as Request,
        createResponse().res
      )
    ).rejects.toThrow()
    expect(search).not.toHaveBeenCalled()
  })
})
