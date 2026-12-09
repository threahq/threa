import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTestTransaction, setupTestDatabase, testMessageContent, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository, type Stream } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import {
  AgentSessionRepository,
  resolveContextWindowPolicy,
  DEFAULT_CONTEXT_WINDOW_CHARS,
} from "../../src/features/agents"
import type { PoolClient } from "pg"
import { userId, workspaceId, streamId, messageId, sessionId, personaId } from "../../src/lib/id"
import { StreamTypes, Visibilities, AgentSessionStatuses } from "@threahq/types"

type StreamType = (typeof StreamTypes)[keyof typeof StreamTypes]

const TEST_PERSONA_ID = personaId()

async function setupWorkspaceMember(client: PoolClient): Promise<{ workspaceId: string; memberId: string }> {
  const wsId = workspaceId()
  const workosUserId = userId()
  await WorkspaceRepository.insert(client, {
    id: wsId,
    name: "Window Policy Workspace",
    slug: `cwp-ws-${wsId}`,
    createdBy: workosUserId,
  })
  const member = await addTestMember(client, wsId, workosUserId)
  return { workspaceId: wsId, memberId: member.id }
}

async function insertStream(client: PoolClient, wsId: string, memberId: string, type: StreamType): Promise<Stream> {
  return StreamRepository.insert(client, {
    id: streamId(),
    workspaceId: wsId,
    type,
    displayName: type === StreamTypes.DM ? undefined : `${type} stream`,
    visibility: Visibilities.PRIVATE,
    createdBy: memberId,
  })
}

async function insertMessages(
  client: PoolClient,
  wsId: string,
  streamIdArg: string,
  authorId: string,
  count: number
): Promise<void> {
  for (let i = 1; i <= count; i++) {
    await MessageRepository.insert(client, {
      workspaceId: wsId,
      id: messageId(),
      streamId: streamIdArg,
      sequence: BigInt(i),
      authorId,
      authorType: "user",
      ...testMessageContent(`message ${i}`),
    })
  }
}

async function insertCompletedSession(
  client: PoolClient,
  wsIdArg: string,
  streamIdArg: string,
  lastSeenSequence: bigint
): Promise<void> {
  const id = sessionId()
  await AgentSessionRepository.insert(client, {
    id,
    workspaceId: wsIdArg,
    streamId: streamIdArg,
    personaId: TEST_PERSONA_ID,
    triggerMessageId: messageId(),
    status: AgentSessionStatuses.RUNNING,
    serverId: "test-server",
  })
  await AgentSessionRepository.completeSession(client, wsIdArg, id, { lastSeenSequence })
}

describe("resolveContextWindowPolicy", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("bounded surfaces are one episode — always carry digests", async () => {
    await withTestTransaction(pool, async (client) => {
      const { workspaceId: wsId, memberId } = await setupWorkspaceMember(client)
      const scratchpad = await insertStream(client, wsId, memberId, StreamTypes.SCRATCHPAD)

      const policy = await resolveContextWindowPolicy(client, { stream: scratchpad, maxMessages: 3 })

      expect(policy).toEqual({
        episode: { kind: "stream" },
        maxMessages: 3,
        maxChars: DEFAULT_CONTEXT_WINDOW_CHARS,
        carryDigests: true,
      })
    })
  })

  test("DM continues when the prior cursor is inside the window", async () => {
    await withTestTransaction(pool, async (client) => {
      const { workspaceId: wsId, memberId } = await setupWorkspaceMember(client)
      const dm = await insertStream(client, wsId, memberId, StreamTypes.DM)
      await insertMessages(client, wsId, dm.id, memberId, 5)
      await insertCompletedSession(client, wsId, dm.id, BigInt(4))

      const policy = await resolveContextWindowPolicy(client, { stream: dm, maxMessages: 3 })

      expect(policy).toEqual({
        episode: { kind: "dm-recency", continues: true },
        maxMessages: 3,
        maxChars: DEFAULT_CONTEXT_WINDOW_CHARS,
        carryDigests: true,
      })
    })
  })

  test("DM starts fresh when the prior cursor fell outside the window", async () => {
    await withTestTransaction(pool, async (client) => {
      const { workspaceId: wsId, memberId } = await setupWorkspaceMember(client)
      const dm = await insertStream(client, wsId, memberId, StreamTypes.DM)
      await insertMessages(client, wsId, dm.id, memberId, 5)
      await insertCompletedSession(client, wsId, dm.id, BigInt(2))

      const policy = await resolveContextWindowPolicy(client, { stream: dm, maxMessages: 3 })

      expect(policy).toEqual({
        episode: { kind: "dm-recency", continues: false },
        maxMessages: 3,
        maxChars: DEFAULT_CONTEXT_WINDOW_CHARS,
        carryDigests: false,
      })
    })
  })
})
