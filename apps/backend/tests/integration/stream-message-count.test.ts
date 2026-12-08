import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, testMessageContent, addTestMember } from "./setup"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { processChunk } from "../../src/features/streams/message-count-backfill"
import { EventService } from "../../src/features/messaging"
import { streamId, userId, workspaceId } from "../../src/lib/id"
import { Visibilities, type Visibility } from "@threahq/types"

describe("Stream all-time message count", () => {
  let pool: Pool
  let eventService: EventService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    eventService = new EventService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  async function setup(visibility: Visibility = Visibilities.PRIVATE) {
    const wsId = workspaceId()
    const sid = streamId()
    const actor = await addTestMember(pool, wsId, userId())
    await StreamRepository.insert(pool, {
      id: sid,
      workspaceId: wsId,
      type: "channel",
      visibility,
      createdBy: actor.id,
    })
    await StreamMemberRepository.insert(pool, wsId, sid, actor.id)
    return { wsId, sid, actorId: actor.id }
  }

  async function send(wsId: string, sid: string, authorId: string, text = "hello"): Promise<string> {
    const message = await eventService.createMessage({
      workspaceId: wsId,
      streamId: sid,
      authorId,
      authorType: "user",
      ...testMessageContent(text),
    })
    return message.id
  }

  async function stored(sid: string) {
    const result = await pool.query<{ message_count: number | null; message_count_revision: number }>(
      "SELECT message_count, message_count_revision FROM streams WHERE id = $1",
      [sid]
    )
    return { count: result.rows[0].message_count, revision: result.rows[0].message_count_revision }
  }

  async function published(sid: string) {
    const result = await pool.query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM outbox WHERE event_type = 'stream:message_count' AND payload->>'streamId' = $1 ORDER BY id",
      [sid]
    )
    return result.rows.map((row) => row.payload)
  }

  test("should count sends and deletes, publish each absolute count, and ignore a repeat delete", async () => {
    const { wsId, sid, actorId } = await setup(Visibilities.PUBLIC)
    const first = await send(wsId, sid, actorId)
    await send(wsId, sid, actorId)
    await eventService.deleteMessageInternal({ workspaceId: wsId, messageId: first, streamId: sid, actorId })
    await eventService.deleteMessageInternal({ workspaceId: wsId, messageId: first, streamId: sid, actorId })

    const base = { workspaceId: wsId, streamId: sid, rootStreamId: null, streamVisibility: Visibilities.PUBLIC }
    expect({ stored: await stored(sid), published: await published(sid) }).toEqual({
      stored: { count: 1, revision: 3 },
      published: [
        { ...base, messageCount: 1, messageCountRevision: 1 },
        { ...base, messageCount: 2, messageCountRevision: 2 },
        { ...base, messageCount: 1, messageCountRevision: 3 },
      ],
    })
  })

  test("should move counts from the source stream to the destination thread", async () => {
    const { wsId, sid, actorId } = await setup()
    const target = await send(wsId, sid, actorId, "target")
    await send(wsId, sid, actorId, "keep")
    const movedA = await send(wsId, sid, actorId, "moved a")
    const movedB = await send(wsId, sid, actorId, "moved b")

    const validation = await eventService.validateMoveMessagesToThread({
      workspaceId: wsId,
      sourceStreamId: sid,
      targetMessageId: target,
      messageIds: [movedA, movedB],
      actorId,
    })
    await eventService.moveMessagesToThreadInternal({
      workspaceId: wsId,
      sourceStreamId: sid,
      targetMessageId: target,
      messageIds: [movedA, movedB],
      actorId,
      leaseKey: validation.leaseKey,
    })

    const thread = await pool.query<{ id: string }>("SELECT id FROM streams WHERE parent_stream_id = $1", [sid])
    const threadId = thread.rows[0].id
    expect({
      source: (await stored(sid)).count,
      thread: (await stored(threadId)).count,
      threadEvent: (await published(threadId)).at(-1),
    }).toEqual({
      source: 2,
      thread: 2,
      threadEvent: {
        workspaceId: wsId,
        streamId: threadId,
        rootStreamId: sid,
        streamVisibility: Visibilities.PRIVATE,
        messageCount: 2,
        messageCountRevision: 1,
      },
    })
  })

  test("should count every concurrent send exactly once", async () => {
    const { wsId, sid, actorId } = await setup()
    await Promise.all(Array.from({ length: 12 }, (_, i) => send(wsId, sid, actorId, `burst ${i}`)))

    expect(await stored(sid)).toEqual({ count: 12, revision: 12 })
  })

  test("should land on the true count when sends race the backfill recount", async () => {
    const { wsId, sid, actorId } = await setup()
    await send(wsId, sid, actorId)
    await pool.query("UPDATE streams SET message_count = NULL WHERE id = $1", [sid])

    await Promise.all([
      processChunk({ pool }, wsId, { ids: [sid] }),
      ...Array.from({ length: 8 }, (_, i) => send(wsId, sid, actorId, `race ${i}`)),
    ])

    expect((await stored(sid)).count).toBe(9)
  })
})
