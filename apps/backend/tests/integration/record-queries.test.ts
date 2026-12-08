import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import {
  RecordMessageRepository,
  RecordStreamRepository,
  RecordUserRepository,
  findMemoryModeStream,
  isMemoryAutomationOn,
  type RecordMessage,
  type RecordStream,
} from "@threahq/record"
import { MemoryModes, Visibilities } from "@threahq/types"
import { WorkspaceRepository, UserRepository } from "../../src/features/workspaces"
import { StreamRepository, StreamService, type Stream } from "../../src/features/streams"
import { EventService, MessageRepository, type Message } from "../../src/features/messaging"
import { userId, workspaceId } from "../../src/lib/id"
import { setupTestDatabase, testMessageContent, withTransaction } from "./setup"

function streamContract(stream: Stream | null): RecordStream | null {
  if (!stream) return null
  return {
    id: stream.id,
    workspaceId: stream.workspaceId,
    type: stream.type,
    rootStreamId: stream.rootStreamId,
    parentStreamId: stream.parentStreamId,
    parentAnchorId: stream.parentAnchorId,
    displayName: stream.displayName,
    slug: stream.slug,
    visibility: stream.visibility,
    memoryMode: stream.memoryMode!,
    createdBy: stream.createdBy,
    archivedAt: stream.archivedAt,
    replyCount: stream.replyCount,
    createdAt: stream.createdAt,
  }
}

function messageContract(message: Message | null | undefined): RecordMessage | null {
  if (!message) return null
  return {
    id: message.id,
    streamId: message.streamId,
    sequence: message.sequence,
    authorId: message.authorId,
    authorType: message.authorType,
    contentJson: message.contentJson,
    contentMarkdown: message.contentMarkdown,
    metadata: message.metadata,
    conversationIntent: message.conversationIntent,
    revision: message.revision,
    editedAt: message.editedAt,
    deletedAt: message.deletedAt,
    createdAt: message.createdAt,
  }
}

describe("record contract reads", () => {
  let pool: Pool
  let streamService: StreamService
  let eventService: EventService

  const wsId = workspaceId()
  const otherWsId = workspaceId()
  const ownerId = userId()
  let channel: Stream
  let thread: Stream
  let nestedThread: Stream
  let m1: Message
  let m2: Message
  let m3: Message
  let m4: Message
  let r1: Message
  let r2: Message
  let n1: Message

  async function readThrea(id: string): Promise<RecordMessage | null> {
    return messageContract(await MessageRepository.findById(pool, wsId, id))
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
    eventService = new EventService(pool)

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Record Queries",
        slug: `record-ws-${wsId}`,
        createdBy: ownerId,
      })
      await WorkspaceRepository.insert(client, {
        id: otherWsId,
        name: "Record Queries Other",
        slug: `record-ws-${otherWsId}`,
        createdBy: ownerId,
      })
      await UserRepository.insert(client, {
        id: ownerId,
        workspaceId: wsId,
        workosUserId: `workos_${ownerId}`,
        email: `${ownerId.toLowerCase()}@test.local`,
        name: "Record Owner",
        role: "admin",
        slug: `record-owner-${ownerId.toLowerCase()}`,
        timezone: "Europe/Stockholm",
        locale: "sv-SE",
      })
    })

    channel = await streamService.createChannel({
      workspaceId: wsId,
      slug: `record-channel-${Date.now()}`,
      displayName: "Record Channel",
      createdBy: ownerId,
      visibility: Visibilities.PRIVATE,
    })
    const send = (streamId: string, text: string) =>
      eventService.createMessage({
        workspaceId: wsId,
        streamId,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent(text),
      })
    m1 = await send(channel.id, "first")
    m2 = await send(channel.id, "second")
    m3 = await send(channel.id, "third")
    m4 = await send(channel.id, "fourth, later deleted")
    thread = await streamService.createThread({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: m1.id,
      createdBy: ownerId,
      principal: { kind: "user", userId: ownerId },
    })
    r1 = await send(thread.id, "reply one")
    r2 = await send(thread.id, "reply two")
    nestedThread = await streamService.createThread({
      workspaceId: wsId,
      parentStreamId: thread.id,
      parentAnchorId: r1.id,
      createdBy: ownerId,
      principal: { kind: "user", userId: ownerId },
    })
    n1 = await send(nestedThread.id, "nested reply")
    await MessageRepository.softDelete(pool, wsId, m4.id)
  })

  afterAll(async () => {
    await pool.end()
  })

  test("stream reads return the contract columns of Threa's own rows, scoped to the workspace", async () => {
    const [byId, byIds, fromOtherWorkspace, threaChannel, threaThread] = await Promise.all([
      RecordStreamRepository.findById(pool, wsId, thread.id),
      RecordStreamRepository.findByIds(pool, wsId, [channel.id, "stream_missing"]),
      RecordStreamRepository.findById(pool, otherWsId, channel.id),
      StreamRepository.findById(pool, wsId, channel.id),
      StreamRepository.findById(pool, wsId, thread.id),
    ])

    expect({ byId, byIds, fromOtherWorkspace }).toEqual({
      byId: streamContract(threaThread),
      byIds: [streamContract(threaChannel)!],
      fromOtherWorkspace: null,
    })
  })

  test("findAnchorsWithReplies keeps only anchors whose thread has live replies", async () => {
    const anchors = await RecordStreamRepository.findAnchorsWithReplies(pool, wsId, channel.id, [m1.id, m2.id])

    expect([...anchors]).toEqual([m1.id])
  })

  test("a thread's memory mode follows its root (INV-62)", async () => {
    const before = await findMemoryModeStream(pool, wsId, thread.id)
    await StreamRepository.update(pool, wsId, channel.id, { memoryMode: MemoryModes.OFF })
    const after = await findMemoryModeStream(pool, wsId, thread.id)
    await StreamRepository.update(pool, wsId, channel.id, { memoryMode: MemoryModes.AUTO })

    expect({
      beforeId: before?.id,
      beforeOn: isMemoryAutomationOn(before),
      afterOn: isMemoryAutomationOn(after),
      missing: await findMemoryModeStream(pool, wsId, "stream_missing"),
    }).toEqual({ beforeId: channel.id, beforeOn: true, afterOn: false, missing: null })
  })

  test("message reads by id return the contract columns of Threa's own rows", async () => {
    const [byId, deleted, missing, fromOtherWorkspace, byIds] = await Promise.all([
      RecordMessageRepository.findById(pool, wsId, m1.id),
      RecordMessageRepository.findById(pool, wsId, m4.id),
      RecordMessageRepository.findById(pool, wsId, "msg_missing"),
      RecordMessageRepository.findByIds(pool, otherWsId, [m1.id]),
      RecordMessageRepository.findByIds(pool, wsId, [m1.id, r1.id, "msg_missing"]),
    ])

    expect({ byId, deleted, missing, fromOtherWorkspace: [...fromOtherWorkspace], byIds: [...byIds] }).toEqual({
      byId: await readThrea(m1.id),
      deleted: await readThrea(m4.id),
      missing: null,
      fromOtherWorkspace: [],
      byIds: [
        [m1.id, (await readThrea(m1.id))!],
        [r1.id, (await readThrea(r1.id))!],
      ],
    })
    expect(deleted?.deletedAt).toBeInstanceOf(Date)
  })

  test("locking reads return the rows in sequence order inside a transaction", async () => {
    const { single, many } = await withTransaction(pool, async (client) => ({
      single: await RecordMessageRepository.findByIdForUpdate(client, wsId, m2.id),
      many: await RecordMessageRepository.findByIdsForUpdate(client, wsId, [m3.id, m1.id, m2.id]),
    }))

    expect({ single, many: many.map((m) => m.id) }).toEqual({
      single: await readThrea(m2.id),
      many: [m1.id, m2.id, m3.id],
    })
  })

  test("findByIdsInStreams drops ids outside the given streams and deleted messages", async () => {
    const found = await RecordMessageRepository.findByIdsInStreams(pool, wsId, [m1.id, m4.id, r1.id], [channel.id])

    expect([...found.keys()]).toEqual([m1.id])
  })

  test("findSurrounding returns the target with its live neighbours in sequence order", async () => {
    const around = await RecordMessageRepository.findSurrounding(pool, wsId, m2.id, channel.id, 1, 1)

    expect(around.map((m) => m.id)).toEqual([m1.id, m2.id, m3.id])
  })

  test("findThreadMessages groups each anchor's replies chronologically", async () => {
    const byAnchor = await RecordMessageRepository.findThreadMessages(pool, wsId, [m1.id, m2.id], {
      minReplies: 1,
      maxReplies: 10,
      maxChars: 10_000,
      sentBy: new Date(),
    })

    expect([...byAnchor].map(([anchor, messages]) => [anchor, messages.map((m) => m.id)])).toEqual([
      [m1.id, [r1.id, r2.id]],
    ])
  })

  test("findThreadTrees walks nested threads with each row's anchor and depth", async () => {
    const tree = await RecordMessageRepository.findThreadTrees(pool, wsId, [m1.id])

    expect(tree.sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))).toEqual(
      [
        { id: r1.id, streamId: thread.id, authorId: ownerId, conversationIntent: null, anchorId: m1.id, depth: 1 },
        { id: r2.id, streamId: thread.id, authorId: ownerId, conversationIntent: null, anchorId: m1.id, depth: 1 },
        {
          id: n1.id,
          streamId: nestedThread.id,
          authorId: ownerId,
          conversationIntent: null,
          anchorId: r1.id,
          depth: 2,
        },
      ].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))
    )
  })

  test("user reads return name, timezone and locale, scoped to the workspace", async () => {
    const [users, fromOtherWorkspace] = await Promise.all([
      RecordUserRepository.findByIds(pool, wsId, [ownerId, "usr_missing"]),
      RecordUserRepository.findByIds(pool, otherWsId, [ownerId]),
    ])

    expect({ users, fromOtherWorkspace }).toEqual({
      users: [{ id: ownerId, workspaceId: wsId, name: "Record Owner", timezone: "Europe/Stockholm", locale: "sv-SE" }],
      fromOtherWorkspace: [],
    })
  })
})
