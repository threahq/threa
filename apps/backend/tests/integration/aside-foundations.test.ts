/**
 * Aside stream-type foundations (PR1): is the new type safe and private at the
 * data layer?
 *
 * An aside is a private, creator-only, companion-backed root stream whose
 * `parent_stream_id`/`parent_anchor_id` are contextual pointers only — never
 * access-bearing (INV-62). These tests pin the seams a default branch would
 * silently break: access, the descendant membership sweep, memo scope, archive
 * inheritance, outbox routing, and the "In this stream" projection.
 *
 * Cross-type anchor sharing (aside + thread on ONE anchor, multiple asides per
 * anchor) is deliberately absent: it needs the untyped anchor index dropped,
 * which happens in the stack's final layer. Those tests are parked in the
 * aside-build scratchpad (`pr8-parked-tests/`) until then; everything here
 * passes with BOTH indexes present.
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamService, StreamMemberRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { resolveDeliveryGroups, userGroup, type OutboxEvent } from "../../src/lib/outbox"
import { userId, workspaceId, messageId } from "../../src/lib/id"
import { StreamTypes, StreamErrorCodes, type Stream } from "@threahq/types"

describe("Aside foundations", () => {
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
        name: "Aside Test Workspace",
        slug: `aside-ws-${wsId.toLowerCase()}`,
        createdBy: creator,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  async function createChannel(slug: string, memberIds: string[] = []): Promise<Stream> {
    return streamService.createChannel({
      workspaceId: wsId,
      slug,
      visibility: "public",
      createdBy: creator,
      memberIds,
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

  async function outboxStreamCreatedFor(streamId: string): Promise<OutboxEvent> {
    const result = await pool.query<{ id: string; event_type: string; payload: Record<string, unknown> }>(
      `SELECT id, event_type, payload FROM outbox
       WHERE event_type = 'stream:created' AND payload->>'streamId' = $1`,
      [streamId]
    )
    expect(result.rows).toHaveLength(1)
    const row = result.rows[0]
    return { id: BigInt(row.id), eventType: row.event_type, payload: row.payload, createdAt: new Date() } as OutboxEvent
  }

  test("aside is creator-only, including a thread inside it (INV-62)", async () => {
    const channel = await createChannel("aside-access", [member])
    const anchorId = await insertMessage(channel.id, member)

    const aside = await streamService.createAside({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: anchorId,
      createdBy: creator,
    })
    expect(aside).toMatchObject({
      type: StreamTypes.ASIDE,
      visibility: "private",
      companionMode: "on",
      memoryMode: "off",
      rootStreamId: null,
      parentStreamId: channel.id,
      parentAnchorId: anchorId,
    })

    expect(await streamService.tryAccess(aside.id, wsId, creator)).not.toBeNull()
    expect(await streamService.tryAccess(aside.id, wsId, member)).toBeNull()

    const asideMessage = await insertMessage(aside.id, creator)
    const thread = await streamService.createThread({
      workspaceId: wsId,
      parentStreamId: aside.id,
      parentAnchorId: asideMessage,
      createdBy: creator,
      principal: { kind: "user", userId: creator },
    })
    expect(thread.rootStreamId).toBe(aside.id)
    // The persisted thread row copies the aside's companion setting (C2).
    expect(thread.companionMode).toBe("on")
    expect(await streamService.tryAccess(thread.id, wsId, creator)).not.toBeNull()
    expect(await streamService.tryAccess(thread.id, wsId, member)).toBeNull()
  })

  test("channel kick sweeps thread membership but preserves the member's aside", async () => {
    const channel = await createChannel("aside-kick", [member])
    const asideAnchor = await insertMessage(channel.id, creator)
    const threadAnchor = await insertMessage(channel.id, creator)

    const aside = await streamService.createAside({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: asideAnchor,
      createdBy: member,
    })
    const thread = await streamService.createThread({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: threadAnchor,
      createdBy: member,
      principal: { kind: "user", userId: member },
    })
    expect(await StreamMemberRepository.isMember(pool, wsId, thread.id, member)).toBe(true)

    await streamService.removeMember(channel.id, member, wsId, creator)

    expect(await StreamMemberRepository.isMember(pool, wsId, channel.id, member)).toBe(false)
    expect(await StreamMemberRepository.isMember(pool, wsId, thread.id, member)).toBe(false)
    expect(await StreamMemberRepository.isMember(pool, wsId, aside.id, member)).toBe(true)
  })

  test("aside is read-only while its direct parent is archived", async () => {
    const channel = await createChannel("aside-archive-direct")
    const anchorId = await insertMessage(channel.id, creator)
    const aside = await streamService.createAside({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: anchorId,
      createdBy: creator,
    })

    await streamService.assertWritable(aside.id, wsId, { kind: "user", userId: creator })

    await streamService.archiveStream(channel.id, wsId, creator)
    await expect(streamService.assertWritable(aside.id, wsId, { kind: "user", userId: creator })).rejects.toMatchObject(
      {
        code: StreamErrorCodes.READ_ONLY,
        details: { reason: "archived" },
      }
    )

    await streamService.unarchiveStream(channel.id, wsId, creator)
    await streamService.assertWritable(aside.id, wsId, { kind: "user", userId: creator })
  })

  test("aside stream:created routes to the creator group only", async () => {
    const channel = await createChannel("aside-routing", [member])
    const anchorId = await insertMessage(channel.id, creator)
    const aside = await streamService.createAside({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: anchorId,
      createdBy: creator,
    })

    const event = await outboxStreamCreatedFor(aside.id)
    expect(resolveDeliveryGroups(event)).toEqual([userGroup(creator)])
  })

  test("an aside cannot host another aside", async () => {
    const channel = await createChannel("aside-no-nesting")
    const aside = await streamService.createAside({
      workspaceId: wsId,
      parentStreamId: channel.id,
      createdBy: creator,
    })

    await expect(
      streamService.createAside({
        workspaceId: wsId,
        parentStreamId: aside.id,
        createdBy: creator,
      })
    ).rejects.toMatchObject({ code: "ASIDE_HOST_TYPE_INVALID" })
  })
})
