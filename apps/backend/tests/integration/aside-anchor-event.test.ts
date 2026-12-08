/**
 * Aside anchor event (PR2): the `aside:anchored` row is visible exactly to the
 * creator — in the events fetch, in catch-up, and on the wire — and nowhere
 * else. Emitted in the aside-creation transaction (INV-4), author-scoped like
 * command events, with no broadcast slot (INV-61).
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamService, StreamEventRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { ConversationRepository } from "@threahq/memory"
import { userId, workspaceId, messageId, conversationId } from "../../src/lib/id"
import type { AsideAnchoredEventPayload, Stream } from "@threahq/types"

describe("Aside anchor event", () => {
  let pool: Pool
  let streamService: StreamService
  let wsId: string
  let creator: string
  let member: string
  let sequence = 1n

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
    wsId = workspaceId()
    await withTransaction(pool, async (client) => {
      creator = (await addTestMember(client, wsId, userId())).id
      member = (await addTestMember(client, wsId, userId())).id
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Aside Anchor Test Workspace",
        slug: `aside-anchor-ws-${wsId.toLowerCase()}`,
        createdBy: creator,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  async function createChannel(slug: string): Promise<Stream> {
    return streamService.createChannel({
      workspaceId: wsId,
      slug,
      visibility: "public",
      createdBy: creator,
      memberIds: [member],
    })
  }

  async function insertMessage(streamId: string, authorId: string): Promise<string> {
    const id = messageId()
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: wsId,
        id,
        streamId,
        sequence: sequence++,
        authorId,
        authorType: "user",
        ...testMessageContent("host message"),
      })
    })
    return id
  }

  async function insertConversation(streamId: string): Promise<string> {
    const id = conversationId()
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, { id, streamId, workspaceId: wsId })
    })
    return id
  }

  /** The anchor rows one viewer gets back from the host stream's events fetch. */
  async function anchorRowsFor(hostStreamId: string, viewerId: string) {
    const events = await StreamEventRepository.list(pool, wsId, hostStreamId, { viewerId })
    return events.filter((event) => event.eventType === "aside:anchored")
  }

  test("the anchor row reaches the creator's fetch and never another member's", async () => {
    const channel = await createChannel("aside-anchor-fetch")
    const anchorId = await insertMessage(channel.id, member)
    const aside = await streamService.createAside({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: anchorId,
      createdBy: creator,
    })

    const creatorRows = await anchorRowsFor(channel.id, creator)
    expect(creatorRows).toHaveLength(1)
    expect(creatorRows[0]).toMatchObject({
      streamId: channel.id,
      actorId: creator,
      actorType: "user",
      // No broadcast slot: the row is invisible to every other viewer, so a slot
      // would be a permanent hole in their chain (INV-61).
      broadcastSequence: null,
      payload: { asideId: aside.id, anchorId } satisfies AsideAnchoredEventPayload,
    })

    expect(await anchorRowsFor(channel.id, member)).toEqual([])
  })

  test("a conversation outside the host is rejected; a non-member sees only the host 404", async () => {
    const channel = await createChannel("aside-anchor-conv-host")
    const elsewhere = await streamService.createChannel({
      workspaceId: wsId,
      slug: "aside-anchor-conv-elsewhere",
      visibility: "private",
      createdBy: creator,
    })
    const foreignConversation = await insertConversation(elsewhere.id)
    await expect(
      streamService.createAside({
        workspaceId: wsId,
        parentStreamId: channel.id,
        conversationId: foreignConversation,
        createdBy: creator,
      })
    ).rejects.toMatchObject({ status: 400, code: "ASIDE_CONVERSATION_INVALID" })

    // The host access check runs first: a non-member gets the same 404 whether
    // or not the conversation id is real, so the check is no existence oracle.
    const hostConversation = await insertConversation(elsewhere.id)
    await expect(
      streamService.createAside({
        workspaceId: wsId,
        parentStreamId: elsewhere.id,
        conversationId: hostConversation,
        createdBy: member,
      })
    ).rejects.toMatchObject({ status: 404, code: "STREAM_NOT_FOUND" })
  })
})
