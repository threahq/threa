import { ConversationRepository } from "@threahq/memory"
import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamService } from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { createGetStreamMessagesTool } from "../../src/features/agents/tools/search-workspace-tool"
import type { WorkspaceToolDeps } from "../../src/features/agents/tools/tool-deps"
import { conversationId, userId, workspaceId } from "../../src/lib/id"

interface ToolOutput {
  streamId: string
  streamName: string
  url: string
  note?: string
  conversations: Array<{ id: string; topic: string | null; summary: string | null; messageCount: number }>
  messages: Array<{ id: string; content: string; author: string; conversationId: string | null; url: string }>
}

describe("get_stream_messages conversation context", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function setup() {
    const wsId = workspaceId()
    let author = userId()
    let authorName = ""
    await withTransaction(pool, async (client) => {
      const member = await addTestMember(client, wsId, author)
      author = member.id
      authorName = member.name
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Stream Messages Workspace",
        slug: `stream-messages-${wsId.toLowerCase()}`,
        createdBy: author,
      })
    })
    const channel = await new StreamService(pool).createChannel({
      workspaceId: wsId,
      slug: "outage-notes",
      visibility: "private",
      createdBy: author,
      memberIds: [],
    })
    const events = new EventService(pool)
    const post = async (text: string) =>
      (
        await events.createMessage({
          workspaceId: wsId,
          streamId: channel.id,
          authorId: author,
          authorType: "user",
          ...testMessageContent(text),
        })
      ).id
    const conversation = async (topicSummary: string, summary: string, messageIds: string[]) => {
      const id = conversationId()
      await ConversationRepository.insert(pool, { id, streamId: channel.id, workspaceId: wsId, topicSummary, summary })
      await ConversationRepository.addPrimaryMessages(pool, wsId, id, messageIds, [author])
      return id
    }
    const tool = createGetStreamMessagesTool({
      db: pool,
      workspaceId: wsId,
      accessibleStreamIds: [channel.id],
      invokingUserId: author,
      memoViewerUserId: undefined,
      memoAudience: { kind: "users", userIds: [author] },
      peopleViewer: { kind: "user", userId: author },
      searchService: {} as WorkspaceToolDeps["searchService"],
      storage: {} as WorkspaceToolDeps["storage"],
      attachmentService: {} as WorkspaceToolDeps["attachmentService"],
      memoExplorer: {} as WorkspaceToolDeps["memoExplorer"],
    })
    const read = async (limit: number) => {
      const result = await tool.config.execute({ stream: channel.id, limit }, { toolCallId: "t1" })
      expect(result.provenanceStreamIds).toEqual([channel.id])
      return JSON.parse(result.output) as ToolOutput
    }
    return { wsId, channel, authorName, post, conversation, read }
  }

  test("should reach back to the conversation's opening message when the window starts partway through it", async () => {
    const { wsId, channel, authorName, post, conversation, read } = await setup()
    const lunch = [await post("Lunch at noon?"), await post("Sure")]
    const outage = [await post("The build server died: the host's disk controller failed, support is on it")]
    for (const text of ["Any ETA?", "Not yet", "Deploys are paused", "Still waiting", "Back up now"]) {
      outage.push(await post(text))
    }
    await conversation("Lunch", "Agreed on lunch.", lunch)
    const outageId = await conversation(
      "Build server outage",
      "Disk controller failure took the build host down.",
      outage
    )

    const output = await read(4)

    expect(output.messages.map((m) => m.id)).toEqual(outage)
    expect(output.messages.every((m) => m.conversationId === outageId)).toBe(true)
    expect(output.messages[0]).toMatchObject({
      author: authorName,
      url: `/w/${wsId}/s/${channel.id}?m=${outage[0]}`,
    })
    expect(output).toMatchObject({
      streamId: channel.id,
      streamName: "outage-notes",
      url: `/w/${wsId}/s/${channel.id}`,
    })
    expect(output.conversations).toEqual([
      {
        id: outageId,
        topic: "Build server outage",
        summary: "Disk controller failure took the build host down.",
        messageCount: 6,
      },
    ])
    expect(output.note).toBeUndefined()
  })

  test("should say how many earlier messages it left out when the conversation does not fit under the cap", async () => {
    const { post, conversation, read } = await setup()
    const ids: string[] = []
    for (let i = 1; i <= 23; i++) ids.push(await post(`step ${i}`))
    await conversation("Long debugging session", "Many steps.", ids)

    const output = await read(18)

    expect(output.messages.map((m) => m.id)).toEqual(ids.slice(3))
    expect(output.note).toBe(
      "3 earlier messages of the conversation the first message belongs to are not shown. Its summary covers them."
    )
  })
})
