import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { deleteAllStreams, withTransaction, setupTestDatabase, testMessageContent } from "./setup"
import {
  StreamService,
  StreamEventRepository,
  StreamMemberRepository,
  SparseReadRepository,
  ReadStateRepository,
  applySparseRead,
} from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { streamId, userId, workspaceId } from "../../src/lib/id"

describe("Sparse read overlay", () => {
  let pool: Pool
  let streamService: StreamService
  let eventService: EventService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
    eventService = new EventService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM stream_member_message_reads")
    await pool.query("DELETE FROM stream_read_state")
    await pool.query("DELETE FROM messages")
    await pool.query("DELETE FROM stream_events")
    await pool.query("DELETE FROM stream_sequences")
    await pool.query("DELETE FROM stream_members")
    await deleteAllStreams(pool)
    await pool.query(
      "DELETE FROM outbox WHERE id > (SELECT COALESCE(MAX(last_processed_id), 0) FROM outbox_listeners WHERE listener_id = 'broadcast')"
    )
  })

  async function seedChannel(memberIds: string[]): Promise<{ wid: string; sid: string; authorId: string }> {
    const wid = workspaceId()
    const sid = streamId()
    const authorId = userId()
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'channel', 'private', $3)`,
        [sid, wid, authorId]
      )
      for (const m of memberIds) await StreamMemberRepository.insert(client, wid, sid, m)
    })
    return { wid, sid, authorId }
  }

  async function sendMessages(wid: string, sid: string, authorId: string, count: number): Promise<string[]> {
    const ids: string[] = []
    for (let i = 1; i <= count; i++) {
      const m = await eventService.createMessage({
        workspaceId: wid,
        streamId: sid,
        authorId,
        authorType: "user",
        ...testMessageContent(`Message ${i}`),
      })
      ids.push(m.id)
    }
    return ids
  }

  async function outboxFor(eventType: string, sid: string): Promise<Array<Record<string, unknown>>> {
    const result = await pool.query(
      `SELECT payload FROM outbox WHERE event_type = $1 AND payload->>'streamId' = $2 ORDER BY id`,
      [eventType, sid]
    )
    return result.rows.map((r) => r.payload)
  }

  async function effectiveUnread(wid: string, sid: string, memberId: string): Promise<number> {
    const readState = await ReadStateRepository.get(pool, wid, sid, memberId)
    const counts = await streamService.getUnreadCounts(wid, [
      { streamId: sid, memberId, lastReadEventId: readState?.lastReadEventId ?? null },
    ])
    return counts.get(sid)?.unreadCount ?? 0
  }

  test("a non-contiguous overlay read drops effective unread without advancing the watermark", async () => {
    const reader = userId()
    const { wid, sid, authorId } = await seedChannel([reader])
    const [, , msg3] = await sendMessages(wid, sid, authorId, 3)

    const snapshot = await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg3] })
    )

    // msg1 above the (null) watermark isn't covered, so no compaction: the
    // watermark stays put and the overlay holds the single hole.
    expect(snapshot).toEqual({
      streamId: sid,
      readMessageIds: [msg3],
      lastReadEventId: null,
      lastReadSequence: "0",
      lastReadOrdinal: 0,
      markedMessageIds: [msg3],
    })
    expect(await effectiveUnread(wid, sid, reader)).toBe(2)

    const emitted = await outboxFor("stream:read_messages", sid)
    expect(emitted).toEqual([
      {
        workspaceId: wid,
        authorId: reader,
        streamId: sid,
        readMessageIds: [msg3],
        lastReadEventId: null,
        lastReadSequence: "0",
        lastReadOrdinal: 0,
        markedMessageIds: [msg3],
      },
    ])
  })

  test("should prune overlay at or below the watermark when no compaction run exists", async () => {
    const reader = userId()
    const { wid, sid, authorId } = await seedChannel([reader])
    const [msg1, msg2, msg3, , msg5] = await sendMessages(wid, sid, authorId, 5)
    await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg1, msg2, msg3] })
    )

    const snapshot = await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg1, msg5] })
    )

    expect({
      readMessageIds: snapshot.readMessageIds,
      unread: await effectiveUnread(wid, sid, reader),
    }).toEqual({ readMessageIds: [msg5], unread: 1 })
  })

  test("should prune overlay at or below the previous message when markUnread advances the watermark", async () => {
    const reader = userId()
    const { wid, sid, authorId } = await seedChannel([reader])
    const [msg1, , msg3, , msg5] = await sendMessages(wid, sid, authorId, 5)
    await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg1] })
    )
    await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg3] })
    )

    await streamService.markUnread(wid, sid, reader, msg5)

    expect({
      overlay: await SparseReadRepository.countOverlay(pool, wid, sid, reader),
      unread: await effectiveUnread(wid, sid, reader),
    }).toEqual({ overlay: 0, unread: 1 })
  })

  test("compaction absorbs the contiguous run into the watermark and prunes the overlay", async () => {
    const reader = userId()
    const { wid, sid, authorId } = await seedChannel([reader])
    const [msg1, msg2, msg3] = await sendMessages(wid, sid, authorId, 3)
    const events = await StreamEventRepository.list(pool, wid, sid)
    const eventByMsg = new Map(events.map((e) => [(e.payload as { messageId: string }).messageId, e]))

    // Read the hole first (msg3), then the run below it (msg1, msg2): the whole
    // 1..3 run is now contiguous from the watermark, so compaction advances to
    // msg3 and prunes every absorbed row.
    await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg3] })
    )
    const snapshot = await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg1, msg2] })
    )

    expect(snapshot).toEqual({
      streamId: sid,
      readMessageIds: [],
      lastReadEventId: eventByMsg.get(msg3)!.id,
      lastReadSequence: eventByMsg.get(msg3)!.sequence.toString(),
      lastReadOrdinal: 3,
      markedMessageIds: [msg1, msg2],
    })
    expect(await SparseReadRepository.countOverlay(pool, wid, sid, reader)).toBe(0)
    expect(await effectiveUnread(wid, sid, reader)).toBe(0)
  })

  test("a non-member thread leg compacts into its own standalone read-state row — never into membership", async () => {
    const reader = userId()
    const { wid, sid, authorId } = await seedChannel([reader])
    const [parentMsg] = await sendMessages(wid, sid, authorId, 1)

    // A thread under the channel root; reader has access via the root but no
    // thread membership row.
    const threadId = streamId()
    await pool.query(
      `INSERT INTO streams (id, workspace_id, type, visibility, created_by, parent_stream_id, parent_anchor_id, root_stream_id)
       VALUES ($1, $2, 'thread', 'private', $3, $4, $5, $4)`,
      [threadId, wid, authorId, sid, parentMsg]
    )
    const threadMsgs = await sendMessages(wid, threadId, authorId, 2)

    const snapshot = await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: threadId, memberId: reader, messageIds: threadMsgs })
    )

    // The contiguous run above the null watermark compacted into the leg's own
    // frontier: watermark at the last read event, absorbed overlay rows pruned.
    const threadEvents = await StreamEventRepository.list(pool, wid, threadId)
    const lastEvent = threadEvents[threadEvents.length - 1]
    expect(snapshot.lastReadEventId).toBe(lastEvent.id)
    expect(snapshot.lastReadSequence).toBe(lastEvent.sequence.toString())
    expect(snapshot.readMessageIds).toEqual([])
    expect(await SparseReadRepository.countOverlay(pool, wid, threadId, reader)).toBe(0)
    // The frontier landed in stream_read_state — and NO membership row was
    // upserted (membership ≠ access ≠ read state, INV-62).
    expect(await StreamMemberRepository.findByStreamAndMember(pool, wid, threadId, reader)).toBeNull()
    const readState = await ReadStateRepository.get(pool, wid, threadId, reader)
    expect(readState?.lastReadEventId).toBe(lastEvent.id)
    expect(readState?.workspaceId).toBe(wid)
  })

  test("double-applying the same read is idempotent (ON CONFLICT) and order-convergent", async () => {
    const reader = userId()
    const { wid, sid, authorId } = await seedChannel([reader])
    const [, , msg3] = await sendMessages(wid, sid, authorId, 3)

    const first = await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg3] })
    )
    const second = await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg3] })
    )

    expect(second).toEqual(first)
    expect(await SparseReadRepository.countOverlay(pool, wid, sid, reader)).toBe(1)
  })

  test("a deleted message inside the run counts as covered — the tide rises over sunken rocks", async () => {
    const reader = userId()
    const { wid, sid, authorId } = await seedChannel([reader])
    const [msg1, msg2, msg3] = await sendMessages(wid, sid, authorId, 3)
    const events = await StreamEventRepository.list(pool, wid, sid)
    const eventByMsg = new Map(events.map((e) => [(e.payload as { messageId: string }).messageId, e]))

    // msg2 deleted: nobody can ever read it, so it must not hold the watermark
    // down. Reading msg1 + msg3 compacts the whole run.
    await eventService.deleteMessageInternal({ workspaceId: wid, streamId: sid, messageId: msg2, actorId: authorId })
    const snapshot = await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg1, msg3] })
    )

    expect(snapshot.lastReadEventId).toBe(eventByMsg.get(msg3)!.id)
    expect(snapshot.readMessageIds).toEqual([])
    expect(await effectiveUnread(wid, sid, reader)).toBe(0)
  })

  test("removing a member purges their overlay so a born-read rejoin can't undercount", async () => {
    const reader = userId()
    const other = userId()
    const { wid, sid, authorId } = await seedChannel([reader, other])
    const [, , msg3] = await sendMessages(wid, sid, authorId, 3)

    // Board-read hole, then the member is removed. The overlay must go with the
    // membership: a rejoin born-reads the watermark at latest, and a surviving
    // row below it would double-subtract in the effective unread count.
    await withTransaction(pool, (client) =>
      applySparseRead(client, { workspaceId: wid, streamId: sid, memberId: reader, messageIds: [msg3] })
    )
    expect(await SparseReadRepository.countOverlay(pool, wid, sid, reader)).toBe(1)

    await streamService.removeMember(sid, reader, wid, other)

    expect(await SparseReadRepository.countOverlay(pool, wid, sid, reader)).toBe(0)
    // The other member's overlay state is untouched by reader's removal.
    expect(await effectiveUnread(wid, sid, other)).toBe(3)
  })
})
