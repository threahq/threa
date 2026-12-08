import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { deleteAllStreams, setupTestDatabase, testMessageContent } from "./setup"
import {
  StreamService,
  StreamReadService,
  StreamEventRepository,
  ReadStateRepository,
} from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { ActivityRepository, ActivityService } from "../../src/features/activity"
import { UserPreferencesRepository } from "../../src/features/user-preferences"
import { streamId, userId, workspaceId } from "../../src/lib/id"
import { ActivityTypes } from "@threahq/types"

/**
 * The sidebar Inbox hold against a real database: `stream_read_state.inbox_held`
 * flips true only when a hold-eligible advance crosses another user's
 * `message_created` event, and only `clearInbox`/`clearInboxHeld` unpin it
 * (INV-62 access, INV-20 race-safe upserts).
 */
describe("inbox hold", () => {
  let pool: Pool
  let streamService: StreamService
  let eventService: EventService
  let activityService: ActivityService
  let streamReadService: StreamReadService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
    eventService = new EventService(pool)
    activityService = new ActivityService({ pool })
    streamReadService = new StreamReadService({ pool, streamService, activityService })
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM user_preference_overrides")
    await pool.query("DELETE FROM stream_member_message_reads")
    await pool.query("DELETE FROM stream_read_state")
    await pool.query("DELETE FROM user_activity")
    await pool.query("DELETE FROM messages")
    await pool.query("DELETE FROM stream_events")
    await pool.query("DELETE FROM stream_sequences")
    await pool.query("DELETE FROM stream_members")
    await deleteAllStreams(pool)
    await pool.query(
      "DELETE FROM outbox WHERE id > (SELECT COALESCE(MAX(last_processed_id), 0) FROM outbox_listeners WHERE listener_id = 'broadcast')"
    )
  })

  async function seedChannel(
    wid: string,
    sid: string,
    createdBy: string,
    visibility: "public" | "private" = "public"
  ): Promise<void> {
    await pool.query(
      `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'channel', $3, $4)`,
      [sid, wid, visibility, createdBy]
    )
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

  async function outboxFor(eventType: string, wid: string): Promise<Array<Record<string, unknown>>> {
    const result = await pool.query(
      `SELECT payload FROM outbox WHERE event_type = $1 AND payload->>'workspaceId' = $2 ORDER BY id`,
      [eventType, wid]
    )
    return result.rows.map((r) => r.payload)
  }

  describe("ReadStateRepository.advance", () => {
    test("holds when the advance crosses another user's message with holdInInbox true", async () => {
      const wid = workspaceId()
      const sid = streamId()
      const author = userId()
      const reader = userId()
      await seedChannel(wid, sid, author)
      await sendMessages(wid, sid, author, 1)
      const [evt] = await StreamEventRepository.list(pool, wid, sid)

      const { held, state } = await ReadStateRepository.advance(pool, wid, sid, reader, evt.id, {
        holdInInbox: true,
      })

      expect(held).toBe(true)
      expect(state?.inboxHeld).toBe(true)
    })

    test("does not hold when holdInInbox is false, even crossing another user's message", async () => {
      const wid = workspaceId()
      const sid = streamId()
      const author = userId()
      const reader = userId()
      await seedChannel(wid, sid, author)
      await sendMessages(wid, sid, author, 1)
      const [evt] = await StreamEventRepository.list(pool, wid, sid)

      const { held, state } = await ReadStateRepository.advance(pool, wid, sid, reader, evt.id, {
        holdInInbox: false,
      })

      expect(held).toBe(false)
      expect(state?.inboxHeld).toBe(false)
    })
  })

  describe("ReadStateRepository.advance inbox floor", () => {
    test("sets the floor to the prior watermark when this call newly holds", async () => {
      const wid = workspaceId()
      const sid = streamId()
      const author = userId()
      const reader = userId()
      await seedChannel(wid, sid, author)
      await sendMessages(wid, sid, author, 2)
      const [evt1] = await StreamEventRepository.list(pool, wid, sid)

      // Reader's frontier before the hold begins.
      await ReadStateRepository.advance(pool, wid, sid, reader, evt1.id, { holdInInbox: false })
      expect((await ReadStateRepository.get(pool, wid, sid, reader))?.inboxFloorEventId).toBeNull()

      await sendMessages(wid, sid, author, 1)
      const [, , evt3] = await StreamEventRepository.list(pool, wid, sid)
      const { state } = await ReadStateRepository.advance(pool, wid, sid, reader, evt3.id, { holdInInbox: true })

      expect(state?.inboxHeld).toBe(true)
      expect(state?.inboxFloorEventId).toBe(evt1.id)
    })
  })

  describe("EventService.createMessage author-send hold", () => {
    describe("default (interaction) mode: a send never creates a hold, and clears an existing one", () => {
      test("does not hold even when the send's own advance crosses another user's unread message", async () => {
        const wid = workspaceId()
        const sid = streamId()
        const other = userId()
        const author = userId()
        await seedChannel(wid, sid, other, "public")
        await sendMessages(wid, sid, other, 1)

        await eventService.createMessage({
          workspaceId: wid,
          streamId: sid,
          authorId: author,
          authorType: "user",
          ...testMessageContent("author's reply"),
        })

        expect((await ReadStateRepository.get(pool, wid, sid, author))?.inboxHeld).toBe(false)
        expect(await outboxFor("stream:inbox_updated", wid)).toEqual([])
      })

      test("clears a pre-existing hold and emits stream:inbox_updated(held: false)", async () => {
        const wid = workspaceId()
        const sid = streamId()
        const other = userId()
        const author = userId()
        await seedChannel(wid, sid, other, "public")
        await sendMessages(wid, sid, other, 1)
        const [evtFirst] = await StreamEventRepository.list(pool, wid, sid)
        // Simulate a prior read that held the stream (e.g. from before the
        // author last sent), independent of the send path under test.
        await ReadStateRepository.advance(pool, wid, sid, author, evtFirst.id, { holdInInbox: true })
        expect((await ReadStateRepository.get(pool, wid, sid, author))?.inboxHeld).toBe(true)

        await eventService.createMessage({
          workspaceId: wid,
          streamId: sid,
          authorId: author,
          authorType: "user",
          ...testMessageContent("author's reply"),
        })

        expect((await ReadStateRepository.get(pool, wid, sid, author))?.inboxHeld).toBe(false)
        expect(await outboxFor("stream:inbox_updated", wid)).toEqual([
          {
            workspaceId: wid,
            authorId: author,
            streamIds: [sid],
            held: false,
          },
        ])
      })
    })

    describe("read mode: never holds", () => {
      test("does not hold even when the send's own advance crosses another user's unread message", async () => {
        const wid = workspaceId()
        const sid = streamId()
        const other = userId()
        const author = userId()
        await seedChannel(wid, sid, other, "public")
        await sendMessages(wid, sid, other, 1)
        await UserPreferencesRepository.setOverride(pool, wid, author, "inboxClearMode", "read")

        await eventService.createMessage({
          workspaceId: wid,
          streamId: sid,
          authorId: author,
          authorType: "user",
          ...testMessageContent("author's reply"),
        })

        expect((await ReadStateRepository.get(pool, wid, sid, author))?.inboxHeld).toBe(false)
        expect(await outboxFor("stream:inbox_updated", wid)).toEqual([])
      })
    })
  })

  describe("ReadStateRepository.listInboxArrivals", () => {
    test("a held stream's arrival is the first other-author message above the frozen floor", async () => {
      const wid = workspaceId()
      const sid = streamId()
      const author = userId()
      const reader = userId()
      await seedChannel(wid, sid, author)
      await sendMessages(wid, sid, author, 1)
      const [evt1] = await StreamEventRepository.list(pool, wid, sid)
      // Frontier before the hold begins.
      await ReadStateRepository.advance(pool, wid, sid, reader, evt1.id, { holdInInbox: false })

      await sendMessages(wid, sid, author, 2)
      const events = await StreamEventRepository.list(pool, wid, sid)
      await ReadStateRepository.advance(pool, wid, sid, reader, events[2].id, { holdInInbox: true })
      // A further read-without-clearing must not move the floor or the arrival.
      await sendMessages(wid, sid, author, 1)
      const eventsAfter = await StreamEventRepository.list(pool, wid, sid)
      await ReadStateRepository.advance(pool, wid, sid, reader, eventsAfter[3].id, { holdInInbox: true })

      const arrivals = await ReadStateRepository.listInboxArrivals(pool, wid, reader, [sid])

      expect(arrivals[sid]).toEqual(events[1].createdAt)
    })
  })

  describe("StreamService.listInboxHeldStreamIds", () => {
    test("should drop a hold on a stream the user can no longer access", async () => {
      const wid = workspaceId()
      const author = userId()
      const reader = userId()
      const readable = streamId()
      const lostAccess = streamId()
      await seedChannel(wid, readable, author, "public")
      await seedChannel(wid, lostAccess, author, "private")
      await sendMessages(wid, readable, author, 1)
      await sendMessages(wid, lostAccess, author, 1)
      const [evtReadable] = await StreamEventRepository.list(pool, wid, readable)
      const [evtLost] = await StreamEventRepository.list(pool, wid, lostAccess)
      await ReadStateRepository.advance(pool, wid, readable, reader, evtReadable.id, { holdInInbox: true })
      await ReadStateRepository.advance(pool, wid, lostAccess, reader, evtLost.id, { holdInInbox: true })

      expect(await streamService.listInboxHeldStreamIds(wid, reader)).toEqual([readable])
    })
  })

  describe("StreamReadService.clearInbox", () => {
    test("restricts to accessible streams — a private channel the user can't read is dropped", async () => {
      const wid = workspaceId()
      const author = userId()
      const reader = userId()
      const readableStream = streamId()
      const privateStream = streamId()
      await seedChannel(wid, readableStream, author, "public")
      await seedChannel(wid, privateStream, author, "private")
      await sendMessages(wid, readableStream, author, 1)
      await sendMessages(wid, privateStream, author, 1)
      const [evtReadable] = await StreamEventRepository.list(pool, wid, readableStream)
      const [evtPrivate] = await StreamEventRepository.list(pool, wid, privateStream)

      await ReadStateRepository.advance(pool, wid, readableStream, reader, evtReadable.id, { holdInInbox: true })
      await ReadStateRepository.advance(pool, wid, privateStream, reader, evtPrivate.id, { holdInInbox: true })

      const result = await streamReadService.clearInbox(wid, reader, [readableStream, privateStream])

      expect(result.clearedStreamIds).toEqual([readableStream])
      expect((await ReadStateRepository.get(pool, wid, readableStream, reader))?.inboxHeld).toBe(false)
      // The private stream's hold is untouched — access was never granted.
      expect((await ReadStateRepository.get(pool, wid, privateStream, reader))?.inboxHeld).toBe(true)
    })

    test("clears a thread the reader isn't a member of, nested under a public channel (INV-62)", async () => {
      const wid = workspaceId()
      const author = userId()
      const reader = userId()
      const root = streamId()
      const thread = streamId()
      await seedChannel(wid, root, author, "public")
      const [rootMsg] = await sendMessages(wid, root, author, 1)
      // A thread's own visibility is irrelevant — access resolves through
      // `root_stream_id` to the public root, so the reader needs no
      // `stream_members` row on either stream.
      await pool.query(
        `INSERT INTO streams (id, workspace_id, type, visibility, created_by, parent_stream_id, parent_anchor_id, root_stream_id)
         VALUES ($1, $2, 'thread', 'private', $3, $4, $5, $4)`,
        [thread, wid, author, root, rootMsg]
      )
      await sendMessages(wid, thread, author, 1)
      const [evtThread] = await StreamEventRepository.list(pool, wid, thread)

      await ReadStateRepository.advance(pool, wid, thread, reader, evtThread.id, { holdInInbox: true })
      expect((await ReadStateRepository.get(pool, wid, thread, reader))?.inboxHeld).toBe(true)

      const result = await streamReadService.clearInbox(wid, reader, [thread])

      expect(result.clearedStreamIds).toEqual([thread])
      expect((await ReadStateRepository.get(pool, wid, thread, reader))?.inboxHeld).toBe(false)
    })

    test("clears inbox_held and emits stream:inbox_updated(held: false) only when something was actually cleared", async () => {
      const wid = workspaceId()
      const author = userId()
      const reader = userId()
      const heldStream = streamId()
      const alreadyCaughtUpStream = streamId()
      await seedChannel(wid, heldStream, author, "public")
      await seedChannel(wid, alreadyCaughtUpStream, author, "public")
      await sendMessages(wid, heldStream, author, 1)
      await sendMessages(wid, alreadyCaughtUpStream, author, 1)
      const [evtHeld] = await StreamEventRepository.list(pool, wid, heldStream)
      const [evtAlreadyCaughtUp] = await StreamEventRepository.list(pool, wid, alreadyCaughtUpStream)

      await ReadStateRepository.advance(pool, wid, heldStream, reader, evtHeld.id, { holdInInbox: true })
      // Already at the latest event and never held — clearInbox should be a
      // true no-op for this stream.
      await ReadStateRepository.advance(pool, wid, alreadyCaughtUpStream, reader, evtAlreadyCaughtUp.id, {
        holdInInbox: false,
      })

      const result = await streamReadService.clearInbox(wid, reader, [heldStream, alreadyCaughtUpStream])

      expect(result.clearedStreamIds).toEqual([heldStream])
      const emitted = await outboxFor("stream:inbox_updated", wid)
      expect(emitted).toEqual([
        {
          workspaceId: wid,
          authorId: reader,
          streamIds: [heldStream],
          held: false,
        },
      ])
    })
  })

  describe("StreamReadService.clearInbox marks activity read", () => {
    async function insertMention(wid: string, reader: string, author: string, sid: string, msgId: string) {
      return ActivityRepository.insert(pool, {
        workspaceId: wid,
        userId: reader,
        activityType: ActivityTypes.MENTION,
        streamId: sid,
        messageId: msgId,
        actorId: author,
        actorType: "user",
      })
    }

    async function readAt(activityId: string | undefined): Promise<Date | null | undefined> {
      const row = await pool.query<{ read_at: Date | null }>(`SELECT read_at FROM user_activity WHERE id = $1`, [
        activityId,
      ])
      return row.rows[0]?.read_at
    }

    test("marks a stream's unread mention read when clear advances its frontier", async () => {
      const wid = workspaceId()
      const author = userId()
      const reader = userId()
      const sid = streamId()
      await seedChannel(wid, sid, author, "public")
      const [msgId] = await sendMessages(wid, sid, author, 1)
      const activity = await insertMention(wid, reader, author, sid, msgId)

      const { frontiers } = await streamReadService.clearInbox(wid, reader, [sid])

      expect(frontiers).toEqual([expect.objectContaining({ streamId: sid })])
      expect(await readAt(activity?.id)).not.toBeNull()
    })
  })
})
