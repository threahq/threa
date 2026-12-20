import { describe, expect, mock, spyOn, test } from "bun:test"
import { createGetStreamMessagesTool, createSearchMessagesTool, createSearchUsersTool } from "./search-workspace-tool"
import type { WorkspaceToolDeps } from "./tool-deps"
import { MessageRepository, type Message } from "../../messaging"
import { StreamRepository, type Stream } from "../../streams"
import { PeoplePurposes, UserRepository } from "../../workspaces"
import { PersonaRepository } from "../persona-repository"
import { BotRepository } from "../../public-api"

function makeDeps(searchService?: unknown): WorkspaceToolDeps {
  return {
    db: {} as WorkspaceToolDeps["db"],
    workspaceId: "ws_1",
    accessibleStreamIds: ["stream_1", "stream_2"],
    invokingUserId: "usr_1",
    memoViewerUserId: undefined,
    memoAudience: { kind: "users", userIds: ["usr_1"] },
    peopleViewer: { kind: "user", userId: "usr_1" },
    searchService: (searchService ?? {
      search: async () => ({ results: [], conversations: [], excludedE2eStreamCount: 0 }),
    }) as WorkspaceToolDeps["searchService"],
    storage: {} as WorkspaceToolDeps["storage"],
    attachmentService: {} as WorkspaceToolDeps["attachmentService"],
    memoExplorer: {} as WorkspaceToolDeps["memoExplorer"],
  }
}

describe("search_messages carries ready-to-use links", () => {
  test("each result includes streamId, authorId, authorType and a message URL; conversations get streamId + URL", async () => {
    const createdAt = new Date("2026-07-01T10:00:00Z")
    const repoSpies = [
      spyOn(StreamRepository, "findByIds").mockResolvedValue([
        { id: "stream_1", type: "channel", displayName: "General", slug: "general" } as Stream,
      ]),
      spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_1", name: "Kris" } as never]),
      spyOn(PersonaRepository, "findByIds").mockResolvedValue([] as never),
    ]
    const search = mock(async () => ({
      results: [
        {
          id: "msg_1",
          streamId: "stream_1",
          content: "We use Bun",
          authorId: "usr_1",
          authorType: "user",
          createdAt,
        },
      ],
      conversations: [
        {
          id: "conv_1",
          streamId: "stream_1",
          topicSummary: "Bun adoption",
          summary: null,
          messageCount: 3,
          firstMessageId: "msg_1",
          firstMessageAt: createdAt,
          lastMessageAt: createdAt,
        },
      ],
      excludedE2eStreamCount: 0,
    }))
    const tool = createSearchMessagesTool(makeDeps({ search }))

    try {
      const result = await tool.config.execute({ query: "bun", exact: false }, { toolCallId: "t1" })
      const output = JSON.parse(result.output)
      expect(result.provenanceStreamIds).toEqual(["stream_1", "stream_1"])
      expect(output.results[0]).toMatchObject({
        id: "msg_1",
        streamId: "stream_1",
        authorId: "usr_1",
        authorType: "user",
        url: "/w/ws_1/s/stream_1?m=msg_1",
      })
      expect(output.conversations[0]).toMatchObject({
        streamId: "stream_1",
        url: "/w/ws_1/s/stream_1?m=msg_1",
      })
    } finally {
      repoSpies.forEach((spy) => spy.mockRestore())
    }
  })
})

describe("search_streams and get_stream_messages carry URLs", () => {
  test("get_stream_messages resolves canonical stream metadata and per-message URLs", async () => {
    const createdAt = new Date("2026-07-01T10:00:00Z")
    const message = {
      id: "msg_1",
      streamId: "stream_1",
      contentMarkdown: "hello",
      authorType: "user",
      authorId: "usr_1",
      createdAt,
    } as unknown as Message
    const list = spyOn(MessageRepository, "list").mockResolvedValue([message])
    const streams = spyOn(StreamRepository, "findByIds").mockResolvedValue([
      { id: "stream_1", type: "channel", displayName: "General", slug: "general" } as Stream,
    ])
    const users = spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_1", name: "Kris" } as never])
    const personas = spyOn(PersonaRepository, "findByIds").mockResolvedValue([] as never)
    const bots = spyOn(BotRepository, "findByIds").mockResolvedValue([] as never)
    const tool = createGetStreamMessagesTool(makeDeps())
    try {
      const result = await tool.config.execute({ stream: "stream_1", limit: 10 }, { toolCallId: "t1" })
      const output = JSON.parse(result.output)
      expect(result.provenanceStreamIds).toEqual(["stream_1"])
      expect(output).toMatchObject({
        stream: "stream_1",
        streamId: "stream_1",
        streamName: "General",
        url: "/w/ws_1/s/stream_1",
      })
      expect(output.messages[0]).toMatchObject({
        id: "msg_1",
        author: "Kris",
        authorId: "usr_1",
        url: "/w/ws_1/s/stream_1?m=msg_1",
      })
      expect(list).toHaveBeenCalledWith(expect.anything(), "ws_1", "stream_1", { limit: 10 })
    } finally {
      ;[list, streams, users, personas, bots].forEach((spy) => spy.mockRestore())
    }
  })
})

describe("search_users people scope", () => {
  test("should search people with the turn's people viewer when the audience is wider than the invoker", async () => {
    const search = spyOn(UserRepository, "searchByNameOrSlug").mockResolvedValue([])
    const tool = createSearchUsersTool({
      ...makeDeps(),
      peopleViewer: { kind: "room", roomStreamId: "stream_room" },
    })
    try {
      await tool.config.execute({ query: "ada" }, { toolCallId: "t1" })
      expect(search.mock.calls[0]?.[4]).toEqual({
        viewer: { kind: "room", roomStreamId: "stream_room" },
        purpose: PeoplePurposes.TARGETABLE,
      })
    } finally {
      search.mockRestore()
    }
  })
})
