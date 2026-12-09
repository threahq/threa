import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTestTransaction, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import {
  StreamService,
  StreamEventRepository,
  StreamMemberRepository,
  StreamRepository,
} from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { setupTestDatabase, testMessageContent } from "./setup"
import { userId, workspaceId, eventId } from "../../src/lib/id"
import { Visibilities } from "@threahq/types"

describe("Thread Graph", () => {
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

  describe("Thread Creation", () => {
    test("nested thread inherits root from parent thread", async () => {
      const ownerId = userId()
      const wsId = workspaceId()

      await withTestTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Nested Thread Workspace",
          slug: `nested-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, ownerId)
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `nested-channel-${Date.now()}`,
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })

      const msg1 = await eventService.createMessage({
        workspaceId: wsId,
        streamId: channel.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Message 1"),
      })

      const thread1 = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: msg1.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      const msg2 = await eventService.createMessage({
        workspaceId: wsId,
        streamId: thread1.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Message 2"),
      })

      const thread2 = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: thread1.id,
        parentAnchorId: msg2.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      expect(thread1.rootStreamId).toBe(channel.id)

      expect(thread2.parentStreamId).toBe(thread1.id)
      expect(thread2.rootStreamId).toBe(channel.id)
    })
  })

  describe("Thread Idempotency", () => {
    test("creating thread for same parent message returns existing thread", async () => {
      const ownerId = userId()
      const wsId = workspaceId()

      await withTestTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Idempotency Test Workspace",
          slug: `idem-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, ownerId)
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `idem-channel-${Date.now()}`,
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })

      const parentMessage = await eventService.createMessage({
        workspaceId: wsId,
        streamId: channel.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Parent message for idempotency test"),
      })

      const thread1 = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: parentMessage.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      const thread2 = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: parentMessage.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      expect(thread2.id).toBe(thread1.id)
      expect(thread2.createdBy).toBe(thread1.createdBy)
    })
  })

  describe("Reply Count", () => {
    test("reply count only tracks direct thread, not nested threads", async () => {
      const ownerId = userId()
      const wsId = workspaceId()

      await withTestTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Nested Reply Count Workspace",
          slug: `nested-reply-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, ownerId)
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `nested-reply-channel-${Date.now()}`,
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })

      const channelMessage = await eventService.createMessage({
        workspaceId: wsId,
        streamId: channel.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Channel message"),
      })

      const thread1 = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: channelMessage.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      const thread1Message = await eventService.createMessage({
        workspaceId: wsId,
        streamId: thread1.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Thread 1 message"),
      })

      const afterThread1Msg = await eventService.getMessageById(wsId, channelMessage.id)
      expect(afterThread1Msg?.replyCount).toBe(1)

      const thread2 = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: thread1.id,
        parentAnchorId: thread1Message.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      await eventService.createMessage({
        workspaceId: wsId,
        streamId: thread2.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Thread 2 message"),
      })

      const afterThread2Msg = await eventService.getMessageById(wsId, channelMessage.id)
      expect(afterThread2Msg?.replyCount).toBe(1)

      const thread1MsgUpdated = await eventService.getMessageById(wsId, thread1Message.id)
      expect(thread1MsgUpdated?.replyCount).toBe(1)
    })
  })

  describe("Event-Anchored Threads", () => {
    async function seedChannel(name: string): Promise<{
      wsId: string
      ownerId: string
      actorId: string
      channelId: string
    }> {
      const ownerId = userId()
      const actorId = userId()
      const wsId = workspaceId()
      await withTestTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: `${name} Workspace`,
          slug: `${name}-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, ownerId)
        await addTestMember(client, wsId, actorId)
      })
      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `${name}-channel-${Date.now()}`,
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })
      return { wsId, ownerId, actorId, channelId: channel.id }
    }

    test("threading a threadable event anchors on the event and adds the event actor", async () => {
      const { wsId, ownerId, actorId, channelId } = await seedChannel("event-anchor")

      const event = await StreamEventRepository.insert(pool, {
        id: eventId(),
        workspaceId: wsId,
        streamId: channelId,
        eventType: "delegation:created",
        payload: {},
        actorId,
        actorType: "user",
      })

      const thread = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channelId,
        parentAnchorId: event.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      expect(thread.parentAnchorId).toBe(event.id)
      expect(thread.rootStreamId).toBe(channelId)
      expect(await streamService.participatesViaRoot(wsId, thread.id, ownerId)).toBe(true)
      expect(await streamService.participatesViaRoot(wsId, thread.id, actorId)).toBe(true)
    })

    test("double-create on the same event anchor is idempotent", async () => {
      const { wsId, ownerId, actorId, channelId } = await seedChannel("event-idempotent")
      const event = await StreamEventRepository.insert(pool, {
        id: eventId(),
        workspaceId: wsId,
        streamId: channelId,
        eventType: "delegation:created",
        payload: {},
        actorId,
        actorType: "user",
      })

      const first = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channelId,
        parentAnchorId: event.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })
      await StreamMemberRepository.insert(pool, wsId, channelId, actorId)
      const second = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channelId,
        parentAnchorId: event.id,
        createdBy: actorId,
        principal: { kind: "user", userId: actorId },
      })

      expect(second.id).toBe(first.id)
      expect(second.createdBy).toBe(first.createdBy)
    })

    test("an event on another stream is rejected with ANCHOR_NOT_FOUND", async () => {
      const { wsId, ownerId, actorId, channelId } = await seedChannel("event-crossstream")
      const other = await streamService.createChannel({
        workspaceId: wsId,
        slug: `event-crossstream-other-${Date.now()}`,
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })
      const event = await StreamEventRepository.insert(pool, {
        id: eventId(),
        workspaceId: wsId,
        streamId: other.id,
        eventType: "delegation:created",
        payload: {},
        actorId,
        actorType: "user",
      })

      await expect(
        streamService.createThread({
          workspaceId: wsId,
          parentStreamId: channelId,
          parentAnchorId: event.id,
          createdBy: ownerId,
          principal: { kind: "user", userId: ownerId },
        })
      ).rejects.toMatchObject({ code: "ANCHOR_NOT_FOUND" })
    })
  })

  describe("Projections: streams.reply_count maintenance + thread:updated", () => {
    async function seedChannel(name: string) {
      const ownerId = userId()
      const actorId = userId()
      const wsId = workspaceId()
      await withTestTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: `${name} Workspace`,
          slug: `${name}-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, ownerId)
        await addTestMember(client, wsId, actorId)
      })
      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `${name}-channel-${Date.now()}`,
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })
      return { wsId, ownerId, actorId, channelId: channel.id }
    }

    async function outboxByAnchor(anchorId: string) {
      const rows = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
        `SELECT event_type, payload FROM outbox
         WHERE event_type IN ('thread:updated', 'message:updated')
           AND (payload->>'anchorId' = $1 OR payload->>'messageId' = $1)
         ORDER BY id ASC`,
        [anchorId]
      )
      return rows.rows
    }

    test("message-anchored reply bumps streams.reply_count and emits thread:updated (no legacy message:updated)", async () => {
      const { wsId, ownerId, channelId } = await seedChannel("proj-msg")
      const parent = await eventService.createMessage({
        workspaceId: wsId,
        streamId: channelId,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("parent"),
      })
      const thread = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channelId,
        parentAnchorId: parent.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      const reply = await eventService.createMessage({
        workspaceId: wsId,
        streamId: thread.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("reply one"),
      })

      const afterReply = await StreamRepository.findById(pool, wsId, thread.id)
      expect(afterReply?.replyCount).toBe(1)
      expect(afterReply?.lastReplyAt).not.toBeNull()

      const emitted = await outboxByAnchor(parent.id)
      const threadUpdated = emitted.find((r) => r.event_type === "thread:updated")
      expect(threadUpdated?.payload).toMatchObject({
        parentStreamId: channelId,
        anchorId: parent.id,
        threadId: thread.id,
        replyCount: 1,
      })
      expect(emitted.some((r) => r.event_type === "message:updated")).toBe(false)

      await eventService.deleteMessageInternal({
        workspaceId: wsId,
        streamId: thread.id,
        messageId: reply.id,
        actorId: ownerId,
      })
      const afterDelete = await StreamRepository.findById(pool, wsId, thread.id)
      expect(afterDelete?.replyCount).toBe(0)
    })
  })
})
