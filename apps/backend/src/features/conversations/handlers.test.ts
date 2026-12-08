import { describe, test, expect, mock, beforeEach } from "bun:test"
import { createConversationHandlers } from "./handlers"
import { StreamNotFoundError } from "../../lib/errors"

function mockReq(overrides: Record<string, unknown> = {}) {
  return {
    user: { id: "usr_1" },
    workspaceId: "ws_1",
    params: { streamId: "stream_1" },
    query: {},
    ...overrides,
  } as never
}

function mockRes() {
  const res = {
    statusCode: 200,
    body: null as unknown,
    locals: {} as Record<string, unknown>,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(data: unknown) {
      res.body = data
      return res
    },
  }
  return res as never
}

describe("Conversation Handlers", () => {
  const mockValidateStreamAccess = mock(() => Promise.resolve({ id: "stream_1", workspaceId: "ws_1" }))
  const mockListByStream = mock(() => Promise.resolve([] as Record<string, unknown>[]))
  const mockListByWorkspace = mock(() =>
    Promise.resolve({ posts: [] as Record<string, unknown>[], nextCursor: null as string | null })
  )
  const mockGetById = mock((_workspaceId: string, _conversationId: string) =>
    Promise.resolve(null as Record<string, unknown> | null)
  )
  const mockGetMessages = mock(() => Promise.resolve([] as Record<string, unknown>[]))
  const mockGetBoardPostById = mock(() => Promise.resolve(null as Record<string, unknown> | null))
  const mockUpdateConversation = mock(() => Promise.resolve({ conversation: {} as Record<string, unknown> }))
  const mockHideConversation = mock(() => Promise.resolve({ hiddenAt: "2026-07-05T00:00:00.000Z" }))
  const mockUnhideConversation = mock(() => Promise.resolve())
  const mockMuteStream = mock(() => Promise.resolve())
  const mockUnmuteStream = mock(() => Promise.resolve())
  const mockGetExclusions = mock(() =>
    Promise.resolve({
      hiddenConversations: [] as { conversationId: string; hiddenAt: string }[],
      mutedStreamIds: [] as string[],
    })
  )
  const mockSplitThread = mock(() =>
    Promise.resolve({ conversation: { id: "conv_new" }, sourceConversation: { id: "conv_1" } })
  )

  const handlers = createConversationHandlers({
    conversationService: {
      listByStream: mockListByStream,
      listByWorkspace: mockListByWorkspace,
      getById: mockGetById,
      getMessages: mockGetMessages,
      getBoardPostById: mockGetBoardPostById,
      updateConversation: mockUpdateConversation,
      splitThreadIntoConversation: mockSplitThread,
    } as never,
    boundaryExtractionService: {
      proposeSplit: mock(() =>
        Promise.resolve({ conversationId: "conv_1", groups: [], confidence: 1, reasoning: null })
      ),
    } as never,
    boardExclusionService: {
      hideConversation: mockHideConversation,
      unhideConversation: mockUnhideConversation,
      muteStream: mockMuteStream,
      unmuteStream: mockUnmuteStream,
      getExclusions: mockGetExclusions,
    } as never,
    streamService: {
      validateStreamAccess: mockValidateStreamAccess,
    } as never,
  })

  beforeEach(() => {
    mockValidateStreamAccess.mockReset()
    mockListByStream.mockReset()
    mockListByWorkspace.mockReset()
    mockGetById.mockReset()
    mockGetMessages.mockReset()
    mockGetBoardPostById.mockReset()
    mockUpdateConversation.mockReset()
    mockHideConversation.mockReset()
    mockUnhideConversation.mockReset()
    mockMuteStream.mockReset()
    mockUnmuteStream.mockReset()
    mockGetExclusions.mockReset()
    mockUpdateConversation.mockResolvedValue({
      conversation: { id: "conv_1", topicSummary: "Renamed", status: "active" },
    })
    mockHideConversation.mockResolvedValue({ hiddenAt: "2026-07-05T00:00:00.000Z" })
    mockGetExclusions.mockResolvedValue({ hiddenConversations: [], mutedStreamIds: [] })
    mockSplitThread.mockReset()
    mockSplitThread.mockResolvedValue({ conversation: { id: "conv_new" }, sourceConversation: { id: "conv_1" } })

    mockValidateStreamAccess.mockResolvedValue({ id: "stream_1", workspaceId: "ws_1" })
    mockListByStream.mockResolvedValue([])
    mockListByWorkspace.mockResolvedValue({ posts: [], nextCursor: null })
    mockGetById.mockResolvedValue({
      id: "conv_1",
      streamId: "stream_1",
      workspaceId: "ws_1",
    })
    mockGetMessages.mockResolvedValue([])
    mockGetBoardPostById.mockResolvedValue({ conversation: { id: "conv_1" }, openingMessage: null })
  })

  describe("listByStream", () => {
    test("should propagate StreamNotFoundError for unauthorized access", async () => {
      mockValidateStreamAccess.mockRejectedValue(new StreamNotFoundError())

      await expect(handlers.listByStream(mockReq(), mockRes())).rejects.toThrow("Stream not found")
    })
  })

  describe("listByWorkspace", () => {
    test("passes workspaceId, userId and validated query (incl. decoded cursor) to the service", async () => {
      const res = mockRes()
      await handlers.listByWorkspace(
        mockReq({ query: { status: "active", limit: "25", cursor: "2026-06-22T12:00:00.000Z|conv_9" } }),
        res
      )

      expect(mockListByWorkspace).toHaveBeenCalledWith("ws_1", "usr_1", {
        status: "active",
        lens: undefined,
        scopeStreamIds: undefined,
        limit: 25,
        cursor: { lastActivityAt: "2026-06-22T12:00:00.000Z", id: "conv_9" },
      })
    })

    test("degrades a retired lens to no lens condition instead of a 400", async () => {
      await handlers.listByWorkspace(mockReq({ query: { lens: "decisions" } }), mockRes())
      expect(mockListByWorkspace).toHaveBeenCalledWith("ws_1", "usr_1", expect.objectContaining({ lens: undefined }))
    })

    test("rejects a types scope outside the root grains with a 400", async () => {
      // `thread` is deliberately not a scope grain — filtering is by root type.
      await expect(
        handlers.listByWorkspace(mockReq({ query: { types: "channel,thread" } }), mockRes())
      ).rejects.toMatchObject({ status: 400 })
    })
  })

  describe("conversation lookup", () => {
    const lookups = [
      ["getMessages", {}],
      ["getBoardMessages", {}],
      ["reassignMessage", { params: { conversationId: "conv_1", messageId: "msg_1" } }],
      ["proposeSplit", {}],
      [
        "applySplit",
        {
          body: {
            groups: [
              { title: "First", messageIds: ["msg_1"] },
              { title: "Second", messageIds: ["msg_2"] },
            ],
          },
        },
      ],
      ["regenerateTitle", { params: { workspaceId: "ws_1", conversationId: "conv_1" }, body: {} }],
      ["hideConversation", {}],
      ["unhideConversation", {}],
      ["markRead", { body: { throughMessageId: "msg_1" } }],
      ["markUnread", { body: { fromMessageId: "msg_1" } }],
    ] as const

    for (const [handler, overrides] of lookups) {
      test(`should 404 from ${handler} when the conversation is not in the request workspace`, async () => {
        mockGetById.mockResolvedValue(null)
        const res = mockRes()
        await handlers[handler](mockReq({ params: { conversationId: "conv_1" }, ...overrides }), res)
        const { statusCode, body } = res as unknown as { statusCode: number; body: unknown }
        expect({ statusCode, body, lookups: mockGetById.mock.calls }).toEqual({
          statusCode: 404,
          body: { error: "Conversation not found" },
          lookups: [["ws_1", "conv_1"]],
        })
      })
    }
  })

  describe("stream access", () => {
    const reads = [
      ["getById", null],
      ["getMessages", mockGetMessages],
      ["getBoardPost", mockGetBoardPostById],
    ] as const

    for (const [handler, read] of reads) {
      test(`${handler} propagates a stream-access rejection without reading or responding`, async () => {
        mockValidateStreamAccess.mockRejectedValue(new StreamNotFoundError())
        const res = mockRes()
        await expect(handlers[handler](mockReq({ params: { conversationId: "conv_1" } }), res)).rejects.toThrow(
          "Stream not found"
        )
        expect({
          access: mockValidateStreamAccess.mock.calls as unknown[],
          body: (res as unknown as { body: unknown }).body,
          reads: read?.mock.calls ?? [],
        }).toEqual({ access: [["stream_1", "ws_1", "usr_1"]], body: null, reads: [] })
      })
    }
  })

  describe("splitThread", () => {
    const req = (overrides: Record<string, unknown> = {}) =>
      mockReq({ params: { conversationId: "conv_1" }, body: { threadStreamId: "thr_1" }, ...overrides })

    test("gates on the conversation's root via validateStreamAccess (INV-62)", async () => {
      await handlers.splitThread(req(), mockRes())
      expect(mockValidateStreamAccess).toHaveBeenCalledWith("stream_1", "ws_1", "usr_1")
    })
  })

  describe("getBoardPost", () => {
    test("404s when the post is empty/gone after the access check", async () => {
      mockGetBoardPostById.mockResolvedValue(null)
      const res = mockRes()
      await handlers.getBoardPost(mockReq({ params: { conversationId: "conv_1" } }), res)
      expect((res as unknown as { statusCode: number }).statusCode).toBe(404)
    })
  })

  describe("updateConversation", () => {
    const req = (body: unknown) => mockReq({ params: { conversationId: "conv_1" }, body })

    test("renames the topic and returns the updated conversation", async () => {
      const res = mockRes()
      await handlers.updateConversation(req({ topicSummary: "New topic" }), res)
      expect(mockValidateStreamAccess).toHaveBeenCalledWith("stream_1", "ws_1", "usr_1")
      expect(mockUpdateConversation).toHaveBeenCalledWith({
        workspaceId: "ws_1",
        conversationId: "conv_1",
        topicSummary: "New topic",
        status: undefined,
        actorUserId: "usr_1",
      })
      expect((res as unknown as { body: unknown }).body).toEqual({
        conversation: { id: "conv_1", topicSummary: "Renamed", status: "active" },
      })
    })

    test("rejects a non-user status (stalled) with a 400", async () => {
      await expect(handlers.updateConversation(req({ status: "stalled" }), mockRes())).rejects.toMatchObject({
        status: 400,
      })
      expect(mockUpdateConversation).not.toHaveBeenCalled()
    })

    test("propagates a stream-access rejection (INV-62) before writing", async () => {
      mockValidateStreamAccess.mockRejectedValue(new Error("Stream not found"))
      await expect(handlers.updateConversation(req({ topicSummary: "x" }), mockRes())).rejects.toThrow(
        "Stream not found"
      )
      expect(mockUpdateConversation).not.toHaveBeenCalled()
    })
  })

  describe("board exclusions", () => {
    test("hideConversation checks access, then delegates", async () => {
      const res = mockRes()
      await handlers.hideConversation(mockReq({ params: { conversationId: "conv_1" } }), res)
      expect(mockValidateStreamAccess).toHaveBeenCalledWith("stream_1", "ws_1", "usr_1")
      expect(mockHideConversation).toHaveBeenCalledWith({
        workspaceId: "ws_1",
        conversationId: "conv_1",
        userId: "usr_1",
      })
      expect((res as unknown as { body: unknown }).body).toEqual({ hiddenAt: "2026-07-05T00:00:00.000Z" })
    })
  })
})
