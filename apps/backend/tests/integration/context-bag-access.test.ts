import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import type { AI } from "@threahq/agent-runtime"
import { ConversationRepository } from "@threahq/memory"
import { ContextIntents, ContextRefKinds, StreamTypes, Visibilities, type ContextRef } from "@threahq/types"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamMemberRepository, StreamRepository, StreamService } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { ContextBagRepository, fetchStreamBag, resolveBagForStream } from "../../src/features/agents"
import { conversationId, messageId, streamId, userId, workspaceId } from "../../src/lib/id"

describe("Context bag access", () => {
  let pool: Pool
  let streamService: StreamService
  let wsId: string
  let creator: string
  let other: string
  let sequence = 1n
  // Never invoked: every bag here inlines its small window, so no summarizer runs.
  const ai = {} as AI

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
    wsId = workspaceId()
    await withTransaction(pool, async (client) => {
      creator = (await addTestMember(client, wsId, userId())).id
      other = (await addTestMember(client, wsId, userId())).id
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Context Bag Access Workspace",
        slug: `context-bag-access-${wsId.toLowerCase()}`,
        createdBy: creator,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  async function insertMessages(streamId: string, authorId: string, count: number): Promise<string[]> {
    const ids: string[] = []
    await withTransaction(pool, async (client) => {
      for (let i = 0; i < count; i++) {
        const id = messageId()
        await MessageRepository.insert(client, {
          workspaceId: wsId,
          id,
          streamId,
          sequence: sequence++,
          authorId,
          authorType: "user",
          ...testMessageContent(`message ${i} in ${streamId}`),
        })
        ids.push(id)
      }
    })
    return ids
  }

  async function scratchpadWithBag(refs: ContextRef[]): Promise<string> {
    const id = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id,
        workspaceId: wsId,
        type: StreamTypes.SCRATCHPAD,
        visibility: Visibilities.PRIVATE,
        createdBy: creator,
      })
      await StreamMemberRepository.insert(client, wsId, id, creator)
      await ContextBagRepository.insert(client, {
        workspaceId: wsId,
        streamId: id,
        intent: ContextIntents.DISCUSS_THREAD,
        refs,
        createdBy: creator,
      })
    })
    return id
  }

  async function resolve(bagStreamId: string) {
    const resolved = await resolveBagForStream(
      { pool, ai, costContext: { workspaceId: wsId, origin: "system" } },
      bagStreamId
    )
    expect(resolved).not.toBeNull()
    return resolved!
  }

  test("should not 403 the bag lookup when the user reads a public channel or a thread inside a member channel without belonging to either", async () => {
    const memberChannel = await streamService.createChannel({
      workspaceId: wsId,
      slug: "bag-member-channel",
      visibility: "private",
      createdBy: other,
      memberIds: [creator],
    })
    const [anchorId] = await insertMessages(memberChannel.id, other, 1)
    const thread = await streamService.createThreadInternal({
      workspaceId: wsId,
      parentStreamId: memberChannel.id,
      parentAnchorId: anchorId,
      createdBy: other,
    })
    const publicChannel = await streamService.createChannel({
      workspaceId: wsId,
      slug: "bag-public-channel",
      visibility: "public",
      createdBy: other,
    })

    const [threadBag, publicBag] = await Promise.all([
      fetchStreamBag(pool, { workspaceId: wsId, streamId: thread.id, userId: creator }),
      fetchStreamBag(pool, { workspaceId: wsId, streamId: publicChannel.id, userId: creator }),
    ])

    expect({ threadBag, publicBag }).toEqual({
      threadBag: { bag: null, refs: [] },
      publicBag: { bag: null, refs: [] },
    })
  })

  test("should label a conversation ref from the conversation's own root when the stored streamId names another stream", async () => {
    const root = await streamService.createChannel({
      workspaceId: wsId,
      slug: "bag-conversation-root",
      visibility: "public",
      createdBy: other,
    })
    const secret = await streamService.createChannel({
      workspaceId: wsId,
      slug: "bag-secret",
      visibility: "private",
      createdBy: other,
    })
    await insertMessages(secret.id, other, 3)
    const [memberId] = await insertMessages(root.id, other, 1)
    const convId = conversationId()
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, { id: convId, streamId: root.id, workspaceId: wsId })
      await ConversationRepository.addPrimaryMessage(client, wsId, convId, memberId, other)
    })
    const bagStreamId = await scratchpadWithBag([
      { kind: ContextRefKinds.CONVERSATION, streamId: secret.id, conversationId: convId },
    ])

    const [chip, resolved] = await Promise.all([
      fetchStreamBag(pool, { workspaceId: wsId, streamId: bagStreamId, userId: creator }),
      resolve(bagStreamId),
    ])

    expect({
      chip: chip.refs.map((r) => ({ streamId: r.streamId, slug: r.source.slug, itemCount: r.source.itemCount })),
      trace: resolved.refs.map((r) => ({ streamId: r.streamId, slug: r.source.slug, itemCount: r.source.itemCount })),
    }).toEqual({
      chip: [{ streamId: root.id, slug: "bag-conversation-root", itemCount: 1 }],
      trace: [{ streamId: root.id, slug: "bag-conversation-root", itemCount: 1 }],
    })
  })

  test("should drop a ref from the agent's context when the bag creator can no longer read its source", async () => {
    const channel = await streamService.createChannel({
      workspaceId: wsId,
      slug: "bag-revoked",
      visibility: "private",
      createdBy: other,
      memberIds: [creator],
    })
    await insertMessages(channel.id, other, 2)
    const bagStreamId = await scratchpadWithBag([{ kind: ContextRefKinds.THREAD, streamId: channel.id }])

    const before = (await resolve(bagStreamId)).refs.map((r) => r.streamId)
    await StreamMemberRepository.delete(pool, wsId, channel.id, creator)
    const after = (await resolve(bagStreamId)).refs.map((r) => r.streamId)

    expect({ before, after }).toEqual({ before: [channel.id], after: [] })
  })

  test("should leave a soft-deleted thread root out of a thread ref's items when the anchor was deleted", async () => {
    const channel = await streamService.createChannel({
      workspaceId: wsId,
      slug: "bag-deleted-root",
      visibility: "public",
      createdBy: creator,
    })
    const [anchorId] = await insertMessages(channel.id, creator, 1)
    const thread = await streamService.createThreadInternal({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: anchorId,
      createdBy: creator,
    })
    const replies = await insertMessages(thread.id, creator, 2)
    await MessageRepository.softDelete(pool, wsId, anchorId)
    const bagStreamId = await scratchpadWithBag([{ kind: ContextRefKinds.THREAD, streamId: thread.id }])

    const resolved = await resolve(bagStreamId)

    expect(resolved.refs.map((r) => r.items.map((m) => m.messageId))).toEqual([replies])
  })
})
