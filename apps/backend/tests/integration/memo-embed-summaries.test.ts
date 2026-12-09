import { MemoRepository } from "@threahq/memory"
import { describe, test, expect, beforeAll, afterAll, spyOn } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { resolveMemoSummariesByStream, threaMemoryQueries } from "../../src/features/memos"
import { userId, workspaceId, streamId, messageId, memoId } from "../../src/lib/id"

describe("MemoRepository.findEmbedSummaries", () => {
  let pool: Pool
  let testWorkspaceId: string
  let testUserId: string

  let citingRoot: string
  let publicChannel: string
  let privateChannel: string
  let citingThread: string
  let stalePublicThread: string

  let sequence = 1n

  async function seedMemo(
    sourceStreamId: string,
    options: { title: string; scope?: "workspace" | "user"; tags?: string[] }
  ): Promise<string> {
    const id = memoId()
    const msgId = messageId()
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: msgId,
        streamId: sourceStreamId,
        sequence: sequence++,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("source"),
      })
      await MemoRepository.insert(client, {
        id,
        workspaceId: testWorkspaceId,
        memoType: "message",
        sourceMessageId: msgId,
        title: options.title,
        abstract: "abstract",
        keyPoints: [],
        sourceMessageIds: [msgId],
        participantIds: [testUserId],
        knowledgeType: "decision",
        tags: options.tags ?? ["settings"],
        status: "active",
        scope: options.scope ?? "workspace",
        scopeUserId: options.scope === "user" ? testUserId : null,
      })
    })
    return id
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testWorkspaceId = workspaceId()
    testUserId = userId()
    citingRoot = streamId()
    publicChannel = streamId()
    privateChannel = streamId()
    citingThread = streamId()
    stalePublicThread = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Memo Embed Summaries",
        slug: `memo-embed-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, testUserId)).id

      for (const [id, visibility] of [
        [citingRoot, "private"],
        [publicChannel, "public"],
        [privateChannel, "private"],
      ] as const) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility,
          slug: `s-${id.slice(-8)}`,
          createdBy: testUserId,
        })
      }

      await StreamRepository.insert(client, {
        id: citingThread,
        workspaceId: testWorkspaceId,
        type: "thread",
        visibility: "private",
        parentStreamId: citingRoot,
        rootStreamId: citingRoot,
        createdBy: testUserId,
      })
      await StreamRepository.insert(client, {
        id: stalePublicThread,
        workspaceId: testWorkspaceId,
        type: "thread",
        visibility: "public",
        parentStreamId: privateChannel,
        rootStreamId: privateChannel,
        createdBy: testUserId,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("summarises a memo sourced in the citing stream itself", async () => {
    const id = await seedMemo(citingRoot, { title: "Theme switch", tags: ["settings", "preferences"] })

    const summaries = await MemoRepository.findEmbedSummaries(
      pool,
      threaMemoryQueries,
      testWorkspaceId,
      [id],
      citingRoot
    )

    expect(summaries.get(id)).toEqual({
      memoId: id,
      title: "Theme switch",
      knowledgeType: "decision",
      memoType: "message",
      tags: ["settings", "preferences"],
      updatedAt: expect.any(String),
      version: expect.any(Number),
    })
  })

  test("withholds a memo sourced in a private stream the room is not", async () => {
    const id = await seedMemo(privateChannel, { title: "Acquisition target" })

    const summaries = await MemoRepository.findEmbedSummaries(
      pool,
      threaMemoryQueries,
      testWorkspaceId,
      [id],
      citingRoot
    )

    expect(summaries.has(id)).toBe(false)
  })

  test("withholds a memo sourced in a stale-public thread of a private root", async () => {
    const id = await seedMemo(stalePublicThread, { title: "Privatized after the thread was made" })

    const viaThread = await MemoRepository.findEmbedSummaries(
      pool,
      threaMemoryQueries,
      testWorkspaceId,
      [id],
      citingRoot
    )
    expect(viaThread.has(id)).toBe(false)

    const viaOwnRoot = await MemoRepository.findEmbedSummaries(
      pool,
      threaMemoryQueries,
      testWorkspaceId,
      [id],
      privateChannel
    )
    expect(viaOwnRoot.get(id)?.title).toBe("Privatized after the thread was made")
  })

  test("should withhold a public memo and keep a guest_public one when the room has a guest member", async () => {
    const guestRoom = streamId()
    const guestPublicChannel = streamId()
    await withTransaction(pool, async (client) => {
      const guest = await addTestMember(client, testWorkspaceId, userId(), "guest")
      for (const [id, visibility] of [
        [guestRoom, "private"],
        [guestPublicChannel, "guest_public"],
      ] as const) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility,
          slug: `s-${id.slice(-8)}`,
          createdBy: testUserId,
        })
      }
      await StreamMemberRepository.insert(client, testWorkspaceId, guestRoom, guest.id)
    })
    const publicMemo = await seedMemo(publicChannel, { title: "Public", tags: ["from-public"] })
    const guestPublicMemo = await seedMemo(guestPublicChannel, { title: "Guest public", tags: ["from-guest-public"] })
    const ownMemo = await seedMemo(guestRoom, { title: "Own", tags: ["from-own-room"] })

    const summaries = await MemoRepository.findEmbedSummaries(
      pool,
      threaMemoryQueries,
      testWorkspaceId,
      [publicMemo, guestPublicMemo, ownMemo],
      guestRoom
    )
    const tags = await MemoRepository.getAllTags(pool, threaMemoryQueries, testWorkspaceId, {
      scopeUserId: null,
      rootStreamId: guestRoom,
    })

    expect({ summaries: [...summaries.keys()].sort(), tags }).toEqual({
      summaries: [guestPublicMemo, ownMemo].sort(),
      tags: ["from-guest-public", "from-own-room"],
    })
  })

  test("resolveMemoSummariesByStream answers each citing stream by its root in two roundtrips", async () => {
    const ownRoom = await seedMemo(citingRoot, { title: "Own room" })
    const otherRoom = await seedMemo(privateChannel, { title: "Other room" })
    const open = await seedMemo(publicChannel, { title: "Open" })
    const ids = [ownRoom, otherRoom, open]
    const missingStream = streamId()
    const foreignThread = streamId()
    const foreignWorkspace = workspaceId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: foreignWorkspace,
        name: "Foreign citing stream",
        slug: `foreign-${foreignWorkspace}`,
        createdBy: testUserId,
      })
      await StreamRepository.insert(client, {
        id: foreignThread,
        workspaceId: foreignWorkspace,
        type: "thread",
        visibility: "private",
        parentStreamId: privateChannel,
        rootStreamId: privateChannel,
        createdBy: testUserId,
      })
    })

    const querySpy = spyOn(pool, "query")
    let roundtrips: number
    let byStream: Awaited<ReturnType<typeof resolveMemoSummariesByStream>>
    try {
      byStream = await resolveMemoSummariesByStream(
        pool,
        testWorkspaceId,
        new Map([
          [citingThread, ids],
          [privateChannel, ids],
          [missingStream, ids],
          [foreignThread, ids],
          [publicChannel, []],
        ])
      )
      roundtrips = querySpy.mock.calls.length
    } finally {
      querySpy.mockRestore()
    }

    const titlesByStream = Object.fromEntries(
      [...byStream].map(([stream, summaries]) => [stream, [...summaries.values()].map((s) => s.title).sort()])
    )
    expect({ roundtrips, titlesByStream }).toEqual({
      roundtrips: 2,
      titlesByStream: {
        [citingThread]: ["Open", "Own room"],
        [privateChannel]: ["Open", "Other room"],
        [missingStream]: [],
        [foreignThread]: [],
        [publicChannel]: [],
      },
    })
  })
})
