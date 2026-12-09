import { StubRelevanceScorer } from "@threahq/memory"
import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository, StreamMemberRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { resolveUserAccessibleStreamIds } from "../../src/features/search"
import { threaStreamGate } from "../../src/features/memos"
import {
  MessageIndexRepository,
  SearchService,
  type EmbeddingServiceLike,
  type SearchPermissions,
} from "@threahq/memory"
import { messageId, userId, workspaceId, streamId } from "../../src/lib/id"
import { Visibilities, StreamTypes } from "@threahq/types"

const EMBEDDING_DIMS = 1536

function unit(i: number): number[] {
  const v = new Array(EMBEDDING_DIMS).fill(0)
  v[i] = 1
  return v
}

function blend(i: number, j: number, w: number): number[] {
  const a = w
  const b = 1 - w
  const norm = Math.sqrt(a * a + b * b)
  const v = new Array(EMBEDDING_DIMS).fill(0)
  v[i] = a / norm
  v[j] = b / norm
  return v
}

function fakeEmbeddingService(vector: number[]): EmbeddingServiceLike {
  return {
    embed: async () => vector,
    embedBatch: async () => [],
  }
}

function makeService(pool: Pool, vector: number[] = unit(0)) {
  return new SearchService({
    pool,
    embeddingService: fakeEmbeddingService(vector),
    queryExpander: { expand: async () => [] },
    memoSearch: { search: async () => [] },
    refiner: { refine: async () => null },
    relevanceScorer: new StubRelevanceScorer(),
    streams: threaStreamGate,
  })
}

describe("Message hybrid search retrieval", () => {
  let pool: Pool
  const nextSequenceByStream = new Map<string, bigint>()

  function seedEmbedding(wsId: string, messageId: string, embedding: number[]) {
    return MessageIndexRepository.updateEmbeddings(pool, wsId, [
      { id: messageId, embedding, sourceHash: "seed", expectedSourceHash: null },
    ])
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seedWorkspaceWithStream(): Promise<{
    workspaceId: string
    userId: string
    streamId: string
  }> {
    const testWorkspaceId = workspaceId()
    let testUserId = userId()
    const testStreamId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Hybrid Search Test Workspace",
        slug: `hybrid-search-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, testUserId)).id
      await StreamRepository.insert(client, {
        id: testStreamId,
        workspaceId: testWorkspaceId,
        type: "scratchpad",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, testUserId)
    })

    return { workspaceId: testWorkspaceId, userId: testUserId, streamId: testStreamId }
  }

  async function postMessage(params: { workspaceId: string; streamId: string; authorId: string; text: string }) {
    const sequence = nextSequenceByStream.get(params.streamId) ?? 1n
    nextSequenceByStream.set(params.streamId, sequence + 1n)
    return MessageRepository.insert(pool, {
      workspaceId: params.workspaceId,
      id: messageId(),
      streamId: params.streamId,
      sequence,
      authorId: params.authorId,
      authorType: "user",
      ...testMessageContent(params.text),
    })
  }

  async function permissionsFor(workspaceId: string, userId: string): Promise<SearchPermissions> {
    const accessibleStreamIds = await resolveUserAccessibleStreamIds(pool, workspaceId, userId, {})
    return { accessibleStreamIds }
  }

  async function seedRailwayMessages(wsId: string, sid: string, uid: string) {
    const twoTermMatch = await postMessage({
      workspaceId: wsId,
      streamId: sid,
      authorId: uid,
      text: "railway deploy failed with a timeout",
    })
    const oneTermMatch = await postMessage({
      workspaceId: wsId,
      streamId: sid,
      authorId: uid,
      text: "the logs on railway show nothing",
    })
    await postMessage({
      workspaceId: wsId,
      streamId: sid,
      authorId: uid,
      text: "lunch tomorrow?",
    })
    return { twoTermMatch, oneTermMatch }
  }

  test("should return keyword hits ranked by term overlap when no message matches every query term", async () => {
    const { workspaceId: wsId, userId: uid, streamId: sid } = await seedWorkspaceWithStream()
    const { twoTermMatch, oneTermMatch } = await seedRailwayMessages(wsId, sid, uid)

    const service = makeService(pool)
    const { results } = await service.search({
      workspaceId: wsId,
      permissions: await permissionsFor(wsId, uid),
      query: "why did the railway deploy break",
    })

    expect(results.map((r) => r.id)).toEqual([twoTermMatch.id, oneTermMatch.id])
  })

  test("should rank a message present in both legs above messages present in only one leg", async () => {
    const { workspaceId: wsId, userId: uid, streamId: sid } = await seedWorkspaceWithStream()

    const both = await postMessage({
      workspaceId: wsId,
      streamId: sid,
      authorId: uid,
      text: "acme project rollout status update",
    })
    await seedEmbedding(wsId, both.id, blend(0, 1, 0.6))

    const semanticOnly = await postMessage({
      workspaceId: wsId,
      streamId: sid,
      authorId: uid,
      text: "banana weather forecast",
    })
    await seedEmbedding(wsId, semanticOnly.id, unit(0))

    const keywordOnly = await postMessage({
      workspaceId: wsId,
      streamId: sid,
      authorId: uid,
      text: "acme project kickoff",
    })
    await seedEmbedding(wsId, keywordOnly.id, unit(5))

    const service = makeService(pool)
    const { results } = await service.search({
      workspaceId: wsId,
      permissions: await permissionsFor(wsId, uid),
      query: "acme project rollout status",
    })

    expect(results.map((r) => r.id)).toEqual([both.id, keywordOnly.id, semanticOnly.id])
  })

  test("should find a message in a thread inside a private channel the user belongs to without a thread membership row, and hide the same shape in a channel the user does not belong to", async () => {
    const testWorkspaceId = workspaceId()
    let ownerId = userId()
    let memberId = userId()

    const memberChannelId = streamId()
    const memberThreadId = streamId()
    const outsiderChannelId = streamId()
    const outsiderThreadId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "INV-62 Search Workspace",
        slug: `inv62-search-${testWorkspaceId}`,
        createdBy: ownerId,
      })
      ownerId = (await addTestMember(client, testWorkspaceId, ownerId)).id
      memberId = (await addTestMember(client, testWorkspaceId, memberId)).id

      await StreamRepository.insert(client, {
        id: memberChannelId,
        workspaceId: testWorkspaceId,
        type: StreamTypes.CHANNEL,
        visibility: Visibilities.PRIVATE,
        companionMode: "off",
        createdBy: ownerId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, memberChannelId, ownerId)
      await StreamMemberRepository.insert(client, testWorkspaceId, memberChannelId, memberId)

      await StreamRepository.insert(client, {
        id: outsiderChannelId,
        workspaceId: testWorkspaceId,
        type: StreamTypes.CHANNEL,
        visibility: Visibilities.PRIVATE,
        companionMode: "off",
        createdBy: ownerId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, outsiderChannelId, ownerId)
    })

    const anchorInMemberChannel = await postMessage({
      workspaceId: testWorkspaceId,
      streamId: memberChannelId,
      authorId: ownerId,
      text: "kicking off the thread",
    })
    const anchorInOutsiderChannel = await postMessage({
      workspaceId: testWorkspaceId,
      streamId: outsiderChannelId,
      authorId: ownerId,
      text: "kicking off another thread",
    })

    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: memberThreadId,
        workspaceId: testWorkspaceId,
        type: StreamTypes.THREAD,
        visibility: Visibilities.PRIVATE,
        parentStreamId: memberChannelId,
        rootStreamId: memberChannelId,
        parentAnchorId: anchorInMemberChannel.id,
        companionMode: "off",
        createdBy: ownerId,
      })
      await StreamRepository.insert(client, {
        id: outsiderThreadId,
        workspaceId: testWorkspaceId,
        type: StreamTypes.THREAD,
        visibility: Visibilities.PRIVATE,
        parentStreamId: outsiderChannelId,
        rootStreamId: outsiderChannelId,
        parentAnchorId: anchorInOutsiderChannel.id,
        companionMode: "off",
        createdBy: ownerId,
      })
    })

    const reachableReply = await postMessage({
      workspaceId: testWorkspaceId,
      streamId: memberThreadId,
      authorId: ownerId,
      text: "gizmoflarp reply visible to the member",
    })
    const unreachableReply = await postMessage({
      workspaceId: testWorkspaceId,
      streamId: outsiderThreadId,
      authorId: ownerId,
      text: "gizmoflarp reply hidden from the member",
    })

    const service = makeService(pool)
    const { results } = await service.search({
      workspaceId: testWorkspaceId,
      permissions: await permissionsFor(testWorkspaceId, memberId),
      query: "gizmoflarp",
      skipEmbedding: true,
    })

    expect(results.map((r) => r.id)).toEqual([reachableReply.id])
    expect(unreachableReply.streamId).toBe(outsiderThreadId)
  })

  test("should apply OR keyword semantics and phrase restriction in fullTextSearch", async () => {
    const { workspaceId: wsId, userId: uid, streamId: sid } = await seedWorkspaceWithStream()
    const { twoTermMatch, oneTermMatch } = await seedRailwayMessages(wsId, sid, uid)

    const service = makeService(pool)

    const orResult = await service.search({
      workspaceId: wsId,
      permissions: await permissionsFor(wsId, uid),
      query: "why did the railway deploy break",
      skipEmbedding: true,
    })
    expect(orResult.results.map((r) => r.id)).toEqual([twoTermMatch.id, oneTermMatch.id])

    const phraseResult = await service.search({
      workspaceId: wsId,
      permissions: await permissionsFor(wsId, uid),
      query: "why did the railway deploy break",
      phrases: ["deploy failed"],
      skipEmbedding: true,
    })
    expect(phraseResult.results.map((r) => r.id)).toEqual([twoTermMatch.id])
  })
})
