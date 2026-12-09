import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember } from "./setup"
import { WorkspaceRepository, WorkspaceService } from "../../src/features/workspaces"
import { StreamEventRepository, StreamService, listAccessibleStreamIds } from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { SearchRepository } from "../../src/features/search"
import { AttachmentRepository } from "../../src/features/attachments"
import { StreamNotFoundError } from "../../src/lib/errors"
import { setupTestDatabase, testMessageContent } from "./setup"
import { userId, workspaceId, eventId, commandId, attachmentId } from "../../src/lib/id"
import { Visibilities, AttachmentSafetyStatuses } from "@threahq/types"

describe("Access Control", () => {
  let pool: Pool
  let streamService: StreamService
  let workspaceService: WorkspaceService
  let eventService: EventService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
    workspaceService = new WorkspaceService(pool, {} as any, {} as any)
    eventService = new EventService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  describe("Workspace Membership", () => {
    test("isMember returns false for non-members", async () => {
      const ownerId = userId()
      const nonMemberId = userId()
      const wsId = workspaceId()

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Test Workspace",
          slug: `test-ws-${wsId}`,
          createdBy: ownerId,
        })
      })

      const isMember = await workspaceService.isMember(wsId, nonMemberId)
      expect(isMember).toBe(false)
    })
  })

  describe("Stream Visibility", () => {
    test("private streams are not visible to non-members", async () => {
      const ownerId = userId()
      const workspaceUserId = userId()
      const wsId = workspaceId()

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Private Test Workspace",
          slug: `private-test-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, workspaceUserId)
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `private-channel-${Date.now()}`,
        displayName: "Private Channel",
        createdBy: ownerId,
        visibility: Visibilities.PRIVATE,
      })

      await expect(streamService.validateStreamAccess(channel.id, wsId, workspaceUserId)).rejects.toThrow(
        StreamNotFoundError
      )
    })

    test("private streams are accessible to stream members", async () => {
      const ownerId = userId()
      const streamMemberId = userId()
      const wsId = workspaceId()
      let streamMemberWorkspaceId = ""

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Private Access Workspace",
          slug: `priv-access-ws-${wsId}`,
          createdBy: ownerId,
        })
        streamMemberWorkspaceId = (await addTestMember(client, wsId, streamMemberId)).id
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `private-member-channel-${Date.now()}`,
        displayName: "Private Member Channel",
        createdBy: ownerId,
        visibility: Visibilities.PRIVATE,
      })

      await streamService.addMember(channel.id, streamMemberWorkspaceId, wsId, ownerId)

      const stream = await streamService.validateStreamAccess(channel.id, wsId, streamMemberWorkspaceId)
      expect(stream.id).toBe(channel.id)
    })
  })

  describe("Stream Listing", () => {
    test("list returns public streams and user's private streams", async () => {
      const user1Id = userId()
      const user2Id = userId()
      const wsId = workspaceId()

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "List Test Workspace",
          slug: `list-test-ws-${wsId}`,
          createdBy: user1Id,
        })
        await addTestMember(client, wsId, user2Id)
      })

      const publicChannel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `list-public-${Date.now()}`,
        displayName: "Public Channel",
        createdBy: user1Id,
        visibility: Visibilities.PUBLIC,
      })

      const user1Scratchpad = await streamService.createScratchpad({
        workspaceId: wsId,
        createdBy: user1Id,
      })

      const user2Scratchpad = await streamService.createScratchpad({
        workspaceId: wsId,
        createdBy: user2Id,
      })

      const user1Streams = await streamService.list(wsId, user1Id)
      const user1StreamIds = user1Streams.map((s) => s.id)
      expect(user1StreamIds).toContain(publicChannel.id)
      expect(user1StreamIds).toContain(user1Scratchpad.id)
      expect(user1StreamIds).not.toContain(user2Scratchpad.id)

      const user2Streams = await streamService.list(wsId, user2Id)
      const user2StreamIds = user2Streams.map((s) => s.id)
      expect(user2StreamIds).toContain(publicChannel.id)
      expect(user2StreamIds).toContain(user2Scratchpad.id)
      expect(user2StreamIds).not.toContain(user1Scratchpad.id)
    })
  })

  describe("Stream Membership Operations", () => {
    test("removing a member revokes access to private stream", async () => {
      const ownerId = userId()
      const removedMemberId = userId()
      const wsId = workspaceId()
      let removedMemberWorkspaceId = ""

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Remove Member Workspace",
          slug: `rm-member-ws-${wsId}`,
          createdBy: ownerId,
        })
        removedMemberWorkspaceId = (await addTestMember(client, wsId, removedMemberId)).id
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `rm-member-channel-${Date.now()}`,
        displayName: "Remove Member Channel",
        createdBy: ownerId,
        visibility: Visibilities.PRIVATE,
      })
      await streamService.addMember(channel.id, removedMemberWorkspaceId, wsId, ownerId)

      const accessBefore = await streamService.validateStreamAccess(channel.id, wsId, removedMemberWorkspaceId)
      expect(accessBefore.id).toBe(channel.id)

      await streamService.removeMember(channel.id, removedMemberWorkspaceId, wsId, ownerId)

      await expect(streamService.validateStreamAccess(channel.id, wsId, removedMemberWorkspaceId)).rejects.toThrow(
        StreamNotFoundError
      )
    })
  })

  describe("Cross-Workspace Isolation", () => {
    test("streams in different workspaces are isolated", async () => {
      const user1Id = userId()
      const user2Id = userId()
      const ws1Id = workspaceId()
      const ws2Id = workspaceId()

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: ws1Id,
          name: "Workspace 1",
          slug: `ws1-${ws1Id}`,
          createdBy: user1Id,
        })
        await WorkspaceRepository.insert(client, {
          id: ws2Id,
          name: "Workspace 2",
          slug: `ws2-${ws2Id}`,
          createdBy: user2Id,
        })
      })

      const ws1Stream = await streamService.createChannel({
        workspaceId: ws1Id,
        slug: `ws1-channel-${Date.now()}`,
        displayName: "WS1 Channel",
        createdBy: user1Id,
        visibility: Visibilities.PUBLIC,
      })

      const access = await streamService.validateStreamAccess(ws1Stream.id, ws1Id, user1Id)
      expect(access.id).toBe(ws1Stream.id)

      await expect(streamService.validateStreamAccess(ws1Stream.id, ws2Id, user2Id)).rejects.toThrow(
        StreamNotFoundError
      )
    })
  })

  describe("Thread Visibility", () => {
    test("thread inherits visibility from parent channel", async () => {
      const ownerId = userId()
      const workspaceUserId = userId()
      const wsId = workspaceId()

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Thread Visibility Workspace",
          slug: `thread-vis-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, workspaceUserId)
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `thread-vis-channel-${Date.now()}`,
        displayName: "Thread Visibility Channel",
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })

      const parentMessage = await eventService.createMessage({
        workspaceId: wsId,
        streamId: channel.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Parent message for thread visibility test"),
      })

      const thread = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: parentMessage.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      expect(thread.visibility).toBe(Visibilities.PUBLIC)
      expect(thread.rootStreamId).toBe(channel.id)

      const access = await streamService.validateStreamAccess(thread.id, wsId, workspaceUserId)
      expect(access.id).toBe(thread.id)
    })

    test("INV-62: a thread anchored on an EVENT in a public channel is accessible via the root (access is anchor-agnostic)", async () => {
      const ownerId = userId()
      const workspaceUserId = userId()
      const wsId = workspaceId()

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Event Anchor Visibility Workspace",
          slug: `event-vis-ws-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, workspaceUserId)
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `event-vis-channel-${Date.now()}`,
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })

      const event = await StreamEventRepository.insert(pool, {
        id: eventId(),
        workspaceId: wsId,
        streamId: channel.id,
        eventType: "delegation:created",
        payload: {},
        actorId: ownerId,
        actorType: "user",
      })

      const thread = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: event.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      expect(thread.parentAnchorId).toBe(event.id)
      expect(thread.visibility).toBe(Visibilities.PUBLIC)

      const access = await streamService.validateStreamAccess(thread.id, wsId, workspaceUserId)
      expect(access.id).toBe(thread.id)
    })

    test("private channel threads require channel membership", async () => {
      const ownerId = userId()
      const nonMemberId = userId()
      const wsId = workspaceId()
      let nonMemberWorkspaceId = ""

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Private Thread Workspace",
          slug: `priv-thread-ws-${wsId}`,
          createdBy: ownerId,
        })
        nonMemberWorkspaceId = (await addTestMember(client, wsId, nonMemberId)).id
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `priv-thread-channel-${Date.now()}`,
        displayName: "Private Thread Channel",
        createdBy: ownerId,
        visibility: Visibilities.PRIVATE,
      })

      const parentMessage = await eventService.createMessage({
        workspaceId: wsId,
        streamId: channel.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Private channel message for thread"),
      })

      const thread = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: parentMessage.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      await expect(streamService.validateStreamAccess(thread.id, wsId, nonMemberWorkspaceId)).rejects.toThrow(
        StreamNotFoundError
      )

      await streamService.addMember(channel.id, nonMemberWorkspaceId, wsId, ownerId)

      const access = await streamService.validateStreamAccess(thread.id, wsId, nonMemberWorkspaceId)
      expect(access.id).toBe(thread.id)
    })

    test("adding member to thread adds them to root stream", async () => {
      const ownerId = userId()
      const newMemberId = userId()
      const wsId = workspaceId()
      let newMemberWorkspaceId = ""

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Thread Add Member Workspace",
          slug: `thread-add-member-ws-${wsId}`,
          createdBy: ownerId,
        })
        newMemberWorkspaceId = (await addTestMember(client, wsId, newMemberId)).id
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `thread-add-member-channel-${Date.now()}`,
        displayName: "Thread Add Member Channel",
        createdBy: ownerId,
        visibility: Visibilities.PRIVATE,
      })

      const parentMessage = await eventService.createMessage({
        workspaceId: wsId,
        streamId: channel.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Message for add member to thread test"),
      })

      const thread = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: channel.id,
        parentAnchorId: parentMessage.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      expect(await streamService.participatesViaRoot(wsId, channel.id, newMemberWorkspaceId)).toBe(false)
      expect(await streamService.participatesViaRoot(wsId, thread.id, newMemberWorkspaceId)).toBe(false)

      await streamService.addMember(thread.id, newMemberWorkspaceId, wsId, ownerId)

      expect(await streamService.participatesViaRoot(wsId, thread.id, newMemberWorkspaceId)).toBe(true)
      expect(await streamService.participatesViaRoot(wsId, channel.id, newMemberWorkspaceId)).toBe(true)
    })
  })

  describe("Command Event Visibility", () => {
    test("command events are only visible to the command author", async () => {
      const userAId = userId()
      const userBId = userId()
      const wsId = workspaceId()
      let userBMemberId = ""

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Command Visibility Workspace",
          slug: `cmd-vis-ws-${wsId}`,
          createdBy: userAId,
        })
        userBMemberId = (await addTestMember(client, wsId, userBId)).id
      })

      const channel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `cmd-vis-channel-${Date.now()}`,
        displayName: "Command Visibility Channel",
        createdBy: userAId,
        visibility: Visibilities.PUBLIC,
      })
      await streamService.addMember(channel.id, userBMemberId, wsId, userAId)

      await eventService.createMessage({
        workspaceId: wsId,
        streamId: channel.id,
        authorId: userAId,
        authorType: "user",
        ...testMessageContent("Regular message visible to all"),
      })

      const cmdId = commandId()
      await withTransaction(pool, async (client) => {
        await StreamEventRepository.insert(client, {
          id: eventId(),
          workspaceId: wsId,
          streamId: channel.id,
          eventType: "command_dispatched",
          payload: {
            commandId: cmdId,
            name: "invite",
            args: "test args",
            status: "dispatched",
          },
          actorId: userAId,
          actorType: "user",
        })

        await StreamEventRepository.insert(client, {
          id: eventId(),
          workspaceId: wsId,
          streamId: channel.id,
          eventType: "command_completed",
          payload: {
            commandId: cmdId,
            result: "test result",
          },
          actorId: userAId,
          actorType: "user",
        })
      })

      const userAEvents = await eventService.listEvents(wsId, channel.id, { viewerId: userAId })
      const userAEventTypes = userAEvents.map((e) => e.eventType)
      expect(userAEventTypes).toContain("message_created")
      expect(userAEventTypes).toContain("command_dispatched")
      expect(userAEventTypes).toContain("command_completed")

      const userBEvents = await eventService.listEvents(wsId, channel.id, { viewerId: userBId })
      const userBEventTypes = userBEvents.map((e) => e.eventType)
      expect(userBEventTypes).toContain("message_created")
      expect(userBEventTypes).not.toContain("command_dispatched")
      expect(userBEventTypes).not.toContain("command_completed")
    })
  })

  describe("Thread → root SQL access predicate (INV-62)", () => {
    async function buildFixture() {
      const ownerId = userId()
      const wsId = workspaceId()
      let viewerId = ""

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "INV-62 Predicate Workspace",
          slug: `inv62-ws-${wsId}`,
          createdBy: ownerId,
        })
        viewerId = (await addTestMember(client, wsId, userId())).id
      })

      const memberPrivateChannel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `inv62-member-private-${Date.now()}`,
        displayName: "Member Private Channel",
        createdBy: ownerId,
        visibility: Visibilities.PRIVATE,
      })
      await streamService.addMember(memberPrivateChannel.id, viewerId, wsId, ownerId)

      const parentMessage = await eventService.createMessage({
        workspaceId: wsId,
        streamId: memberPrivateChannel.id,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Parent message spawning a thread"),
      })
      const memberThread = await streamService.createThread({
        workspaceId: wsId,
        parentStreamId: memberPrivateChannel.id,
        parentAnchorId: parentMessage.id,
        createdBy: ownerId,
        principal: { kind: "user", userId: ownerId },
      })

      const publicChannel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `inv62-public-${Date.now()}`,
        displayName: "Public Channel",
        createdBy: ownerId,
        visibility: Visibilities.PUBLIC,
      })

      const otherPrivateChannel = await streamService.createChannel({
        workspaceId: wsId,
        slug: `inv62-other-private-${Date.now()}`,
        displayName: "Other Private Channel",
        createdBy: ownerId,
        visibility: Visibilities.PRIVATE,
      })

      return {
        wsId,
        viewerId,
        memberThread,
        publicChannel,
        otherPrivateChannel,
      }
    }

    test("listAccessibleStreamIds resolves all three cases through the shared predicate", async () => {
      const { wsId, viewerId, memberThread, publicChannel, otherPrivateChannel } = await buildFixture()

      const accessible = await listAccessibleStreamIds(pool, wsId, viewerId, [
        memberThread.id,
        publicChannel.id,
        otherPrivateChannel.id,
      ])

      expect(accessible.has(memberThread.id)).toBe(true)
      expect(accessible.has(publicChannel.id)).toBe(true)
      expect(accessible.has(otherPrivateChannel.id)).toBe(false)
    })

    test("workspace listings include inherited threads without exposing private roots", async () => {
      const { wsId, viewerId, memberThread, publicChannel, otherPrivateChannel } = await buildFixture()

      const [listed, withPreviews] = await Promise.all([
        streamService.list(wsId, viewerId),
        streamService.listWithPreviews(wsId, viewerId),
      ])

      for (const streams of [listed, withPreviews]) {
        const ids = new Set(streams.map((stream) => stream.id))
        expect(ids.has(memberThread.id)).toBe(true)
        expect(ids.has(publicChannel.id)).toBe(true)
        expect(ids.has(otherPrivateChannel.id)).toBe(false)
      }
    })

    test("search accessible-stream gating resolves all three cases", async () => {
      const { wsId, viewerId, memberThread, publicChannel, otherPrivateChannel } = await buildFixture()

      const accessibleIds = await SearchRepository.getAccessibleStreamsWithMembers(pool, {
        workspaceId: wsId,
        userId: viewerId,
      })
      const accessible = new Set(accessibleIds)

      expect(accessible.has(memberThread.id)).toBe(true)
      expect(accessible.has(publicChannel.id)).toBe(true)
      expect(accessible.has(otherPrivateChannel.id)).toBe(false)
    })

    test("attachment explorer search returns uploads from a thread inside a member channel and from a public channel, never from a private non-member channel", async () => {
      const { wsId, viewerId, memberThread, publicChannel, otherPrivateChannel } = await buildFixture()
      const ownerId = userId()

      const nameToken = `inv62token${Date.now()}`
      const seedAttachment = async (streamIdValue: string, tag: string): Promise<string> => {
        const attId = attachmentId()
        await withTransaction(pool, async (client) => {
          const { message } = await eventService.createMessageInTransaction(client, {
            workspaceId: wsId,
            streamId: streamIdValue,
            authorId: ownerId,
            authorType: "user",
            ...testMessageContent(`attachment carrier ${tag}`),
          })
          await AttachmentRepository.insert(client, {
            id: attId,
            workspaceId: wsId,
            streamId: streamIdValue,
            uploadedBy: ownerId,
            filename: `${nameToken}-${tag}.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 1024,
            storagePath: `/test/${nameToken}-${tag}`,
            safetyStatus: AttachmentSafetyStatuses.CLEAN,
          })
          await client.query(`UPDATE attachments SET message_id = $1 WHERE id = $2`, [message.id, attId])
        })
        return attId
      }

      const threadAttachmentId = await seedAttachment(memberThread.id, "thread")
      const publicAttachmentId = await seedAttachment(publicChannel.id, "public")
      const privateAttachmentId = await seedAttachment(otherPrivateChannel.id, "private")

      const results = await withTransaction(pool, (client) =>
        AttachmentRepository.search(client, {
          workspaceId: wsId,
          userId: viewerId,
          nameSubstring: nameToken,
          limit: 50,
        })
      )
      const foundIds = new Set(results.map((r) => r.id))

      expect(foundIds.has(threadAttachmentId)).toBe(true)
      expect(foundIds.has(publicAttachmentId)).toBe(true)
      expect(foundIds.has(privateAttachmentId)).toBe(false)
    })
  })
})
