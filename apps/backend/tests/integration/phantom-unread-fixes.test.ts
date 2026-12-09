import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { deleteAllStreams, setupIsolatedTestDatabase, testMessageContent, addTestMember } from "./setup"
import {
  StreamEventRepository,
  StreamMemberRepository,
  StreamRepository,
  StreamService,
  ReadStateRepository,
} from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { streamId, userId, workspaceId, activityId } from "../../src/lib/id"

describe("Phantom-unread drift fixes", () => {
  let pool: Pool
  let eventService: EventService
  let streamService: StreamService
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    ;({ pool, cleanup } = await setupIsolatedTestDatabase("phantom-unread"))
    eventService = new EventService(pool)
    streamService = new StreamService(pool)
  }, 30_000)

  afterAll(async () => {
    await cleanup()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM user_activity")
    await pool.query("DELETE FROM stream_member_message_reads")
    await pool.query("DELETE FROM messages")
    await pool.query("DELETE FROM stream_events")
    await pool.query("DELETE FROM stream_sequences")
    await pool.query("DELETE FROM stream_read_state")
    await pool.query("DELETE FROM stream_members")
    await deleteAllStreams(pool)
    await pool.query(
      "DELETE FROM outbox WHERE id > (SELECT COALESCE(MAX(last_processed_id), 0) FROM outbox_listeners WHERE listener_id = 'broadcast')"
    )
  })

  async function send(wid: string, sid: string, authorId: string, text: string): Promise<string> {
    const m = await eventService.createMessage({
      workspaceId: wid,
      streamId: sid,
      authorId,
      authorType: "user",
      ...testMessageContent(text),
    })
    return m.id
  }

  test("A1: messages:moved carries the post-move source message ordinal", async () => {
    const wid = workspaceId()
    const source = streamId()
    const actor = await addTestMember(pool, wid, userId())
    await StreamRepository.insert(pool, {
      id: source,
      workspaceId: wid,
      type: "channel",
      visibility: "private",
      createdBy: actor.id,
    })
    await StreamMemberRepository.insert(pool, wid, source, actor.id)

    const target = await send(wid, source, actor.id, "target")
    const keep = await send(wid, source, actor.id, "keep")
    const movedA = await send(wid, source, actor.id, "moved a")
    const movedB = await send(wid, source, actor.id, "moved b")

    const validation = await eventService.validateMoveMessagesToThread({
      workspaceId: wid,
      sourceStreamId: source,
      targetMessageId: target,
      messageIds: [movedA, movedB],
      actorId: actor.id,
    })
    await eventService.moveMessagesToThreadInternal({
      workspaceId: wid,
      sourceStreamId: source,
      targetMessageId: target,
      messageIds: [movedA, movedB],
      actorId: actor.id,
      leaseKey: validation.leaseKey,
    })

    const moved = await pool.query(
      `SELECT payload FROM outbox WHERE event_type = 'messages:moved' AND payload->>'sourceStreamId' = $1 ORDER BY id DESC LIMIT 1`,
      [source]
    )
    expect(moved.rows[0].payload.sourceMessageOrdinal).toBe(2)
    void keep
  })

  test("A3: a source watermark on a moved event is repointed to the nearest surviving prior event", async () => {
    const wid = workspaceId()
    const source = streamId()
    const actor = await addTestMember(pool, wid, userId())
    const reader = await addTestMember(pool, wid, userId())
    await StreamRepository.insert(pool, {
      id: source,
      workspaceId: wid,
      type: "channel",
      visibility: "private",
      createdBy: actor.id,
    })
    await StreamMemberRepository.insert(pool, wid, source, actor.id)
    await StreamMemberRepository.insert(pool, wid, source, reader.id)

    const target = await send(wid, source, actor.id, "target")
    const m1 = await send(wid, source, actor.id, "m1")
    const m2 = await send(wid, source, actor.id, "m2")
    const m3 = await send(wid, source, actor.id, "m3")

    const events = await StreamEventRepository.list(pool, wid, source)
    const eventByMsg = new Map(events.map((e) => [(e.payload as { messageId: string }).messageId, e]))

    await streamService.markAsRead(wid, source, reader.id, eventByMsg.get(m2)!.id)
    const before = await ReadStateRepository.get(pool, wid, source, reader.id)
    expect(before?.lastReadEventId).toBe(eventByMsg.get(m2)!.id)

    const validation = await eventService.validateMoveMessagesToThread({
      workspaceId: wid,
      sourceStreamId: source,
      targetMessageId: target,
      messageIds: [m2, m3],
      actorId: actor.id,
    })
    await eventService.moveMessagesToThreadInternal({
      workspaceId: wid,
      sourceStreamId: source,
      targetMessageId: target,
      messageIds: [m2, m3],
      actorId: actor.id,
      leaseKey: validation.leaseKey,
    })

    const after = await ReadStateRepository.get(pool, wid, source, reader.id)
    expect(after?.lastReadEventId).toBe(eventByMsg.get(m1)!.id)
    expect(after?.lastReadAt).toEqual(before!.lastReadAt)

    const counts = await streamService.getUnreadCounts(wid, [
      { streamId: source, memberId: reader.id, lastReadEventId: after?.lastReadEventId ?? null },
    ])
    expect(counts.get(source)).toEqual({ unreadCount: 0, totalCount: 2 })
  })

  test("a held inbox floor on a moved event is repointed to the nearest surviving prior event", async () => {
    const wid = workspaceId()
    const source = streamId()
    const actor = await addTestMember(pool, wid, userId())
    const reader = await addTestMember(pool, wid, userId())
    await StreamRepository.insert(pool, {
      id: source,
      workspaceId: wid,
      type: "channel",
      visibility: "private",
      createdBy: actor.id,
    })
    await StreamMemberRepository.insert(pool, wid, source, actor.id)
    await StreamMemberRepository.insert(pool, wid, source, reader.id)

    const target = await send(wid, source, actor.id, "target")
    const m1 = await send(wid, source, actor.id, "m1")
    const m2 = await send(wid, source, actor.id, "m2")
    const m3 = await send(wid, source, actor.id, "m3")
    const events = await StreamEventRepository.list(pool, wid, source)
    const eventByMsg = new Map(events.map((e) => [(e.payload as { messageId: string }).messageId, e]))

    await ReadStateRepository.advance(pool, wid, source, reader.id, eventByMsg.get(m2)!.id, { holdInInbox: false })
    await ReadStateRepository.advance(pool, wid, source, reader.id, eventByMsg.get(m3)!.id, { holdInInbox: true })
    expect((await ReadStateRepository.get(pool, wid, source, reader.id))?.inboxFloorEventId).toBe(
      eventByMsg.get(m2)!.id
    )

    const validation = await eventService.validateMoveMessagesToThread({
      workspaceId: wid,
      sourceStreamId: source,
      targetMessageId: target,
      messageIds: [m2, m3],
      actorId: actor.id,
    })
    await eventService.moveMessagesToThreadInternal({
      workspaceId: wid,
      sourceStreamId: source,
      targetMessageId: target,
      messageIds: [m2, m3],
      actorId: actor.id,
      leaseKey: validation.leaseKey,
    })

    const after = await ReadStateRepository.get(pool, wid, source, reader.id)
    expect({ held: after?.inboxHeld, floor: after?.inboxFloorEventId }).toEqual({
      held: true,
      floor: eventByMsg.get(m1)!.id,
    })
    expect(await ReadStateRepository.listInboxArrivals(pool, wid, reader.id, [source])).toEqual({})
  })

  test("A2: deleting a message marks its unread activity rows read in the same transaction", async () => {
    const wid = workspaceId()
    const source = streamId()
    const actor = await addTestMember(pool, wid, userId())
    const recipient = await addTestMember(pool, wid, userId())
    await StreamRepository.insert(pool, {
      id: source,
      workspaceId: wid,
      type: "channel",
      visibility: "private",
      createdBy: actor.id,
    })
    await StreamMemberRepository.insert(pool, wid, source, actor.id)

    const msg = await send(wid, source, actor.id, "@mention you")

    await pool.query(
      `INSERT INTO user_activity (id, workspace_id, user_id, activity_type, stream_id, message_id, actor_id, actor_type, context, read_at)
       VALUES ($1, $2, $3, 'mention', $4, $5, $6, 'user', '{}'::jsonb, NULL)`,
      [activityId(), wid, recipient.id, source, msg, actor.id]
    )

    await eventService.deleteMessageInternal({
      workspaceId: wid,
      streamId: source,
      messageId: msg,
      actorId: actor.id,
      actorType: "user",
    })

    const row = await pool.query(
      `SELECT read_at FROM user_activity WHERE message_id = $1 AND user_id = $2 AND activity_type = 'mention'`,
      [msg, recipient.id]
    )
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0].read_at).not.toBeNull()
  })
})
