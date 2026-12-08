import { SearchService, StubRelevanceScorer } from "@threahq/memory"
import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamService } from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { resolveUserAccessibleStreamIds } from "../../src/features/search"
import { threaStreamGate } from "../../src/features/memos"
import { createSearchMessagesTool } from "../../src/features/agents/tools/search-workspace-tool"
import type { WorkspaceToolDeps } from "../../src/features/agents/tools/tool-deps"
import { userId, workspaceId } from "../../src/lib/id"

describe("search_messages stream scope", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should include thread replies when search_messages is scoped to a channel (non-member thread inside member channel)", async () => {
    const wsId = workspaceId()
    let viewer = userId()
    let author = userId()
    await withTransaction(pool, async (client) => {
      viewer = (await addTestMember(client, wsId, viewer)).id
      author = (await addTestMember(client, wsId, author)).id
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Search Scope Workspace",
        slug: `search-scope-${wsId.toLowerCase()}`,
        createdBy: author,
      })
    })
    const streamService = new StreamService(pool)
    const events = new EventService(pool)
    const post = (streamId: string, text: string) =>
      events.createMessage({
        workspaceId: wsId,
        streamId,
        authorId: author,
        authorType: "user",
        ...testMessageContent(text),
      })

    const channel = await streamService.createChannel({
      workspaceId: wsId,
      slug: "search-scope-channel",
      visibility: "private",
      createdBy: author,
      memberIds: [viewer],
    })
    const anchor = await post(channel.id, "zebrafinch kickoff in the channel")
    const thread = await streamService.createThreadInternal({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: anchor.id,
      createdBy: author,
    })
    const reply = await post(thread.id, "zebrafinch follow-up in the thread")

    const searchService = new SearchService({
      pool,
      embeddingService: { embed: async () => [], embedBatch: async () => [] },
      queryExpander: { expand: async () => [] },
      memoSearch: { search: async () => [] },
      refiner: { refine: async () => null },
      relevanceScorer: new StubRelevanceScorer(),
      streams: threaStreamGate,
    })
    const tool = createSearchMessagesTool({
      db: pool,
      workspaceId: wsId,
      accessibleStreamIds: await resolveUserAccessibleStreamIds(pool, wsId, viewer, {}),
      invokingUserId: viewer,
      memoViewerUserId: undefined,
      memoAudience: { kind: "users", userIds: [viewer] },
      peopleViewer: { kind: "user", userId: viewer },
      searchService: searchService as WorkspaceToolDeps["searchService"],
      storage: {} as WorkspaceToolDeps["storage"],
      attachmentService: {} as WorkspaceToolDeps["attachmentService"],
      memoExplorer: {} as WorkspaceToolDeps["memoExplorer"],
    })

    const result = await tool.config.execute(
      { query: "zebrafinch", stream: channel.id, exact: true },
      { toolCallId: "t1" }
    )
    const output = JSON.parse(result.output) as { results: Array<{ id: string }> }

    expect(output.results.map((r) => r.id).sort()).toEqual([anchor.id, reply.id].sort())
  })
})
