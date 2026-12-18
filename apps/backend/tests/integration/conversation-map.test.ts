import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import type { Pool } from "pg"
import { ConversationRepository } from "@threahq/memory"
import type { StreamConversationMap } from "@threahq/types"
import {
  TestClient,
  botApiGet,
  createBot,
  createBotKey,
  createChannel,
  createScratchpad,
  createUserKey,
  createWorkspace,
  getUserId,
  grantBotStream,
  joinWorkspace,
  loginAs,
  webApi,
} from "../client"
import { createTestServerPool, testMessageContent, withTransaction } from "./setup"
import { StreamRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { sql } from "../../src/db"
import { conversationId, messageId, streamId } from "../../src/lib/id"

const runId = Math.random().toString(36).slice(2, 8)

type MapResponse = { data: StreamConversationMap }
type ErrorResponse = { code?: string }

describe("public API stream conversation map", () => {
  let pool: Pool
  let owner: TestClient
  let outsider: TestClient
  let ws: string
  let ownerId: string
  let messagesKey: string
  let streamsOnlyKey: string
  let botKey: string
  let botId: string
  let seq = 1_000_000n

  const mapPath = (inStream: string, tz?: string) =>
    `/streams/${inStream}/conversation-map${tz === undefined ? "" : `?${new URLSearchParams({ tz })}`}`

  const asSession = (client: TestClient, inStream: string, tz?: string) =>
    webApi<MapResponse & ErrorResponse>(client, "GET", ws, mapPath(inStream, tz))

  const asKey = (key: string, inStream: string, tz?: string) =>
    botApiGet<MapResponse & ErrorResponse>(owner, ws, mapPath(inStream, tz), key)

  const createChannelWithThread = async (label: string) => {
    const channel = await createChannel(owner, ws, `map-${label}-${runId}`)
    const threadId = streamId()
    await StreamRepository.insert(pool, {
      id: threadId,
      workspaceId: ws,
      type: "thread",
      visibility: "private",
      companionMode: "off",
      createdBy: ownerId,
      parentStreamId: channel.id,
      rootStreamId: channel.id,
    })
    return { channelId: channel.id, threadId }
  }

  const insertMessage = async (
    inStream: string,
    createdAt: string,
    options: { inWorkspace?: string; id?: string; deleted?: boolean } = {}
  ) => {
    const id = options.id ?? messageId()
    const inWorkspace = options.inWorkspace ?? ws
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: inWorkspace,
        id,
        streamId: inStream,
        sequence: seq++,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Synthetic message"),
      })
      await client.query(sql`
        UPDATE messages
        SET created_at = ${createdAt}::timestamptz,
          deleted_at = ${options.deleted ? createdAt : null}::timestamptz
        WHERE workspace_id = ${inWorkspace} AND id = ${id}
      `)
    })
    return id
  }

  const insertConversation = async (
    inStream: string,
    primaryIds: string[],
    options: { inWorkspace?: string; secondaryIds?: string[]; topicSummary?: string } = {}
  ) => {
    const id = conversationId()
    const inWorkspace = options.inWorkspace ?? ws
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id,
        streamId: inStream,
        workspaceId: inWorkspace,
        topicSummary: options.topicSummary ?? `Topic ${id.slice(-6)}`,
      })
      if (primaryIds.length > 0) {
        await ConversationRepository.addPrimaryMessages(client, inWorkspace, id, primaryIds, [ownerId])
      }
      for (const secondaryId of options.secondaryIds ?? []) {
        await ConversationRepository.addSecondaryMessage(client, inWorkspace, id, secondaryId)
      }
    })
    return id
  }

  beforeAll(async () => {
    pool = createTestServerPool()
    owner = new TestClient()
    const ownerUser = await loginAs(owner, `map-owner-${runId}@test.com`, "Map Owner")
    ws = (await createWorkspace(owner, `Map ${runId}`)).id
    ownerId = await getUserId(owner, ws, ownerUser.id)
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
      [ws, ownerUser.id]
    )

    outsider = new TestClient()
    await loginAs(outsider, `map-outsider-${runId}@test.com`, "Map Outsider")
    await joinWorkspace(outsider, ws)

    messagesKey = (await createUserKey(owner, ws, { name: "map-messages", scopes: ["messages:read"] })).value
    streamsOnlyKey = (await createUserKey(owner, ws, { name: "map-streams", scopes: ["streams:read"] })).value
    const bot = await createBot(owner, ws, { type: "shared", name: `Map Bot ${runId}`, slug: `map-bot-${runId}` })
    botId = bot.id
    botKey = await createBotKey(owner, ws, bot.id, ["messages:read"])
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should return every conversation past 50, its threads' too, with day counts summing to messageCount", async () => {
    const { channelId, threadId } = await createChannelWithThread("many")
    const sibling = await createChannelWithThread("sibling")
    const otherWs = (await createWorkspace(owner, `Map other ${runId}`)).id

    const expectedCounts = new Map<string, number>()
    for (let i = 0; i < 55; i++) {
      const day = String((i % 28) + 1).padStart(2, "0")
      const ids: string[] = []
      for (let n = 0; n <= i % 3; n++) {
        ids.push(await insertMessage(channelId, `2026-02-${day}T${String(8 + n).padStart(2, "0")}:00:00Z`))
      }
      if (i === 7) ids.push(await insertMessage(channelId, "2026-03-02T09:00:00Z"))
      expectedCounts.set(await insertConversation(channelId, ids), ids.length)
    }

    const threadMessages = [
      await insertMessage(threadId, "2026-03-01T10:00:00Z"),
      await insertMessage(threadId, "2026-03-03T10:00:00Z"),
    ]
    const secondaryOnly = await insertMessage(threadId, "2026-03-03T11:00:00Z")
    const threadConversation = await insertConversation(threadId, threadMessages, { secondaryIds: [secondaryOnly] })
    expectedCounts.set(threadConversation, 2)

    await insertConversation(sibling.channelId, [await insertMessage(sibling.channelId, "2026-02-01T10:00:00Z")])
    await insertConversation(sibling.threadId, [await insertMessage(sibling.threadId, "2026-02-01T11:00:00Z")])
    const sharedMessageId = threadMessages[0]!
    await insertMessage(channelId, "2026-01-15T10:00:00Z", { inWorkspace: otherWs, id: sharedMessageId })
    await insertConversation(channelId, [sharedMessageId], { inWorkspace: otherWs })

    const { status, data } = await asSession(owner, channelId, "UTC")
    expect(status).toBe(200)
    const map = data.data

    expect(map.conversations.map((c) => c.id)).toEqual([...expectedCounts.keys()])
    expect(map.conversations.find((c) => c.id === threadConversation)?.streamId).toBe(threadId)

    const summed = new Map<string, number>()
    for (const bucket of map.days) {
      summed.set(bucket.conversationId, (summed.get(bucket.conversationId) ?? 0) + bucket.count)
    }
    expect(new Map(map.conversations.map((c) => [c.id, c.messageCount]))).toEqual(expectedCounts)
    expect(summed).toEqual(expectedCounts)

    expect(map.days.filter((d) => d.conversationId === threadConversation)).toEqual([
      { day: "2026-03-01", conversationId: threadConversation, count: 1, firstMessageId: threadMessages[0]! },
      { day: "2026-03-03", conversationId: threadConversation, count: 1, firstMessageId: threadMessages[1]! },
    ])

    const position = new Map(map.conversations.map((c, index) => [c.id, index]))
    const sorted = [...map.days].sort(
      (a, b) => a.day.localeCompare(b.day) || position.get(a.conversationId)! - position.get(b.conversationId)!
    )
    expect(map.days).toEqual(sorted)
  })

  test("should include conversations of threads nested under its threads, but none from a doc's threads", async () => {
    const { channelId, threadId } = await createChannelWithThread("nested")
    const insertStream = async (type: "thread" | "doc", parentStreamId: string) => {
      const id = streamId()
      await StreamRepository.insert(pool, {
        id,
        workspaceId: ws,
        type,
        visibility: "private",
        companionMode: "off",
        createdBy: ownerId,
        parentStreamId,
        rootStreamId: channelId,
      })
      return id
    }
    const nestedThreadId = await insertStream("thread", threadId)
    const docId = await insertStream("doc", channelId)
    const docThreadId = await insertStream("thread", docId)
    const inStream = async (id: string) => insertConversation(id, [await insertMessage(id, "2026-03-12T12:00:00Z")])
    const inChannel = await inStream(channelId)
    const inThread = await inStream(threadId)
    const inNestedThread = await inStream(nestedThreadId)
    await inStream(docId)
    await inStream(docThreadId)

    const { status, data } = await asSession(owner, channelId, "UTC")

    expect({
      status,
      conversations: data.data.conversations.map((c) => [c.id, c.streamId]),
      days: data.data.days.map((d) => d.conversationId),
    }).toEqual({
      status: 200,
      conversations: [
        [inChannel, channelId],
        [inThread, threadId],
        [inNestedThread, nestedThreadId],
      ],
      days: [inChannel, inThread, inNestedThread],
    })
  })

  test("should bucket days in the requested timezone and jump to a day's earliest live message for a user key", async () => {
    const { channelId } = await createChannelWithThread("tz")
    const deletedFirst = await insertMessage(channelId, "2026-03-10T09:00:00Z", { deleted: true })
    const morning = await insertMessage(channelId, "2026-03-10T12:00:00Z")
    const lateEvening = await insertMessage(channelId, "2026-03-10T23:30:00Z")
    const id = await insertConversation(channelId, [deletedFirst, morning, lateEvening])

    const utc = await asKey(messagesKey, channelId, "UTC")
    expect(utc.status).toBe(200)
    expect(utc.data.data.conversations).toEqual([expect.objectContaining({ id, messageCount: 3 })])
    expect(utc.data.data.days).toEqual([{ day: "2026-03-10", conversationId: id, count: 3, firstMessageId: morning }])

    const stockholm = await asKey(messagesKey, channelId, "Europe/Stockholm")
    expect(stockholm.data.data.days).toEqual([
      { day: "2026-03-10", conversationId: id, count: 2, firstMessageId: morning },
      { day: "2026-03-11", conversationId: id, count: 1, firstMessageId: lateEvening },
    ])
  })

  test("should leave out conversations with no message in their own stream, as the v1 conversation list does for empty ones", async () => {
    const { channelId, threadId } = await createChannelWithThread("empty")
    const stays = await insertMessage(channelId, "2026-03-10T12:00:00Z")
    const movedToThread = await insertMessage(threadId, "2026-03-09T12:00:00Z")
    const mapped = await insertConversation(channelId, [movedToThread, stays])
    await insertConversation(channelId, [])
    await insertConversation(channelId, [await insertMessage(threadId, "2026-03-11T12:00:00Z")])

    const viaMap = await asSession(owner, channelId, "UTC")

    expect(viaMap.data.data).toEqual({
      conversations: [expect.objectContaining({ id: mapped, messageCount: 1 })],
      days: [{ day: "2026-03-10", conversationId: mapped, count: 1, firstMessageId: stays }],
    })
  })

  test("should leave out a doc's thread conversations for a reader the doc's share grant admits, as the v1 conversation list does", async () => {
    const { channelId: hostId } = await createChannelWithThread("doc-host")
    const docId = streamId()
    const docThreadId = streamId()
    await StreamRepository.insert(pool, {
      id: docId,
      workspaceId: ws,
      type: "doc",
      visibility: "private",
      companionMode: "off",
      createdBy: ownerId,
      parentStreamId: hostId,
      rootStreamId: hostId,
    })
    await StreamRepository.insert(pool, {
      id: docThreadId,
      workspaceId: ws,
      type: "thread",
      visibility: "private",
      companionMode: "off",
      createdBy: ownerId,
      parentStreamId: docId,
      rootStreamId: hostId,
    })
    const inDoc = await insertConversation(docId, [await insertMessage(docId, "2026-03-10T12:00:00Z")])
    const inDocThread = await insertConversation(docThreadId, [
      await insertMessage(docThreadId, "2026-03-10T13:00:00Z"),
    ])

    const lobby = await createChannel(owner, ws, `map-doc-lobby-${runId}`, "public")
    const shareMessageId = await insertMessage(lobby.id, "2026-03-10T11:00:00Z")
    await pool.query(sql`
      INSERT INTO shared_docs (workspace_id, share_message_id, doc_id, created_by)
      VALUES (${ws}, ${shareMessageId}, ${docId}, ${ownerId})
    `)

    const listed = await webApi<{ data: Array<{ id: string }> }>(
      outsider,
      "GET",
      ws,
      `/conversations?streamId=${docId}`
    )
    const asGrantee = await asSession(outsider, docId, "UTC")
    const asOwner = await asSession(owner, docId, "UTC")

    expect({
      listed: listed.data.data.map((c) => c.id),
      granteeConversations: asGrantee.data.data.conversations.map((c) => c.id),
      granteeDays: asGrantee.data.data.days.map((d) => d.conversationId),
      ownerConversations: asOwner.data.data.conversations.map((c) => c.id),
    }).toEqual({
      listed: [inDoc],
      granteeConversations: [inDoc],
      granteeDays: [inDoc],
      ownerConversations: [inDoc, inDocThread],
    })
  })

  test("should refuse a member without stream access exactly as the v1 conversation list does", async () => {
    const { channelId } = await createChannelWithThread("private")
    await insertConversation(channelId, [await insertMessage(channelId, "2026-03-10T12:00:00Z")])

    const viaList = await webApi<ErrorResponse>(outsider, "GET", ws, `/conversations?streamId=${channelId}`)
    const viaMap = await asSession(outsider, channelId, "UTC")

    expect({ status: viaList.status, code: viaList.data.code }).toEqual({ status: 403, code: "FORBIDDEN" })
    expect({ status: viaMap.status, code: viaMap.data.code }).toEqual({ status: 403, code: "FORBIDDEN" })
  })

  test("should refuse a key without messages:read with INSUFFICIENT_SCOPE", async () => {
    const { channelId } = await createChannelWithThread("scope")
    const { status, data } = await asKey(streamsOnlyKey, channelId, "UTC")
    expect({ status, code: data.code }).toEqual({ status: 403, code: "INSUFFICIENT_SCOPE" })
  })

  test("should map a stream for a bot key only once the bot has been granted the stream", async () => {
    const { channelId, threadId } = await createChannelWithThread("bot")
    const id = await insertConversation(threadId, [await insertMessage(threadId, "2026-03-10T12:00:00Z")])

    const before = await asKey(botKey, channelId, "UTC")
    expect({ status: before.status, code: before.data.code }).toEqual({ status: 403, code: "FORBIDDEN" })

    await grantBotStream(owner, ws, botId, channelId)
    const after = await asKey(botKey, channelId, "UTC")
    expect(after.status).toBe(200)
    expect(after.data.data.conversations.map((c) => ({ id: c.id, streamId: c.streamId }))).toEqual([
      { id, streamId: threadId },
    ])
  })

  test("should title scratchpad conversations as the v1 conversation list does, hiding an encrypted name", async () => {
    const plain = await createScratchpad(owner, ws, "off")
    const sealed = await createScratchpad(owner, ws, "off")
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: sealed.id,
      workspaceId: ws,
      ownerUserId: ownerId,
      ownerUserKeyId: "e2ek_owner",
    })

    for (const scratchpad of [plain, sealed]) {
      await insertConversation(scratchpad.id, [await insertMessage(scratchpad.id, "2026-03-10T12:00:00Z")], {
        topicSummary: "Stored conversation title",
      })
      const listed = await webApi<{ data: Array<{ topicSummary: string | null }> }>(
        owner,
        "GET",
        ws,
        `/conversations?streamId=${scratchpad.id}`
      )
      const mapped = await asSession(owner, scratchpad.id, "UTC")
      expect(mapped.data.data.conversations.map((c) => c.topicSummary)).toEqual(
        listed.data.data.map((c) => c.topicSummary)
      )
    }

    const sealedMap = await asSession(owner, sealed.id, "UTC")
    expect(sealedMap.data.data.conversations.map((c) => c.topicSummary)).toEqual([null])
  })

  test.each([
    ["missing", undefined],
    ["not an IANA zone", "Mars/Olympus_Mons"],
    ["positive offset", "+05:30"],
    ["negative offset", "-08:00"],
    ["compact offset", "+0530"],
  ])("should answer a %s tz with 400 INVALID_TIMEZONE", async (_label, tz) => {
    const { channelId } = await createChannelWithThread(`invalid-tz-${Math.random().toString(36).slice(2, 8)}`)
    const { status, data } = await asSession(owner, channelId, tz)
    expect({ status, code: data.code }).toEqual({ status: 400, code: "INVALID_TIMEZONE" })
  })
})
