import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { streamConnectionId } from "@threahq/backend-common"
import { Pool } from "pg"
import { withTransaction } from "../../src/db"
import { withTestTransaction, addTestMember, seedCompletedLinkPreview, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamService, StreamRepository, StreamMemberRepository } from "../../src/features/streams"
import { setupTestDatabase } from "./setup"
import { messageId, streamId, userId, workspaceId } from "../../src/lib/id"
import { MessageRepository } from "../../src/features/messaging"
import { MessageFormatter } from "@threahq/memory"
import { threaActorDirectory } from "../../src/features/memos"
import {
  DynamicNamingService,
  DynamicNamingStreamTarget,
  type DynamicNamingDecision,
  type DynamicNamingEvaluationInput,
} from "../../src/features/dynamic-naming"

describe("Stream Naming", () => {
  let pool: Pool
  let streamService: StreamService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  describe("Stream title revision", () => {
    test("expected revision, source, and workspace mismatches leave the title unchanged", async () => {
      const ownerId = userId()
      const wsId = workspaceId()
      await withTestTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: wsId,
          name: "Stream CAS Workspace",
          slug: `stream-cas-${wsId}`,
          createdBy: ownerId,
        })
        await addTestMember(client, wsId, ownerId)
      })
      const scratchpad = await streamService.createScratchpad({ workspaceId: wsId, createdBy: ownerId })
      const first = await StreamRepository.updateDisplayName(pool, {
        workspaceId: wsId,
        streamId: scratchpad.id,
        displayName: "Current title",
        source: "generated",
      })

      for (const guard of [
        { workspaceId: wsId, expectedRevision: first!.displayNameRevision + 1 },
        { workspaceId: wsId, expectedSource: "explicit" as const },
        { workspaceId: workspaceId(), expectedRevision: first!.displayNameRevision },
      ]) {
        expect(
          await StreamRepository.updateDisplayName(pool, {
            ...guard,
            streamId: scratchpad.id,
            displayName: "Stale title",
            source: "generated",
          })
        ).toBeNull()
      }
      expect(await StreamRepository.findById(pool, wsId, scratchpad.id)).toMatchObject({
        displayName: "Current title",
        displayNameSource: "generated",
        displayNameRevision: first!.displayNameRevision,
      })
    })
  })
})

describe("Dynamic plaintext stream naming", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function createScratchpad(messageCount = 1) {
    const ownerId = userId()
    const wsId = workspaceId()
    await withTestTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Dynamic Naming Workspace",
        slug: `dynamic-naming-${wsId}`,
        createdBy: ownerId,
      })
      await addTestMember(client, wsId, ownerId)
    })
    const stream = await new StreamService(pool).createScratchpad({ workspaceId: wsId, createdBy: ownerId })
    await withTransaction(pool, async (client) => {
      for (let index = 1; index <= messageCount; index += 1) {
        await MessageRepository.insert(client, {
          workspaceId: wsId,
          id: messageId(),
          streamId: stream.id,
          sequence: BigInt(index),
          authorId: ownerId,
          authorType: "user",
          ...testMessageContent(`Message ${index} about lunar gardening`),
        })
      }
    })
    return { ownerId, wsId, stream }
  }

  function buildService(
    decide: (input: DynamicNamingEvaluationInput) => Promise<DynamicNamingDecision>,
    scheduled: Date[] = []
  ) {
    return new DynamicNamingService(
      pool,
      new Map([["stream", new DynamicNamingStreamTarget(pool, new MessageFormatter(threaActorDirectory))]]),
      { decide },
      {
        schedule: async (_data, processAfter) => {
          if (processAfter) scheduled.push(processAfter)
        },
      },
      () => new Date(Date.now() + 10_000)
    )
  }

  test("should title a thread from what the partner reads when its channel is shared", async () => {
    const ownerId = userId()
    const wsId = workspaceId()
    const rootId = streamId()
    const outsideId = streamId()
    const threadId = streamId()
    const anchorId = messageId()
    const replyId = messageId()
    const prUrl = "https://github.com/acme/private/pull/7"
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: wsId,
        name: "Shared Thread Naming Workspace",
        slug: `shared-thread-naming-${wsId}`,
        createdBy: ownerId,
      })
      await addTestMember(client, wsId, ownerId)
      for (const [id, slug] of [
        [rootId, "gardening"],
        [outsideId, "secret-plans"],
      ]) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: wsId,
          type: "channel",
          slug,
          visibility: "private",
          companionMode: "off",
          createdBy: ownerId,
        })
      }
      await client.query(
        `INSERT INTO stream_connections (workspace_id, id, role, state, stream_id, remote_workspace_id, remote_workspace_name, expires_at, revision)
         VALUES ($1, $2, 'host', 'active', $3, $4, 'Partner', NOW() + INTERVAL '1 day', 1)`,
        [wsId, streamConnectionId(), rootId, workspaceId()]
      )
      await StreamMemberRepository.insert(client, wsId, rootId, ownerId)
      for (const [streamOf, sequence] of [
        [rootId, 1n],
        [outsideId, 2n],
      ] as const) {
        const anchor = streamOf === rootId ? anchorId : messageId()
        await MessageRepository.insert(client, {
          workspaceId: wsId,
          id: anchor,
          streamId: streamOf,
          sequence,
          authorId: ownerId,
          authorType: "user",
          ...testMessageContent("Anchor about moon soil"),
        })
        if (streamOf === rootId) continue
        await StreamRepository.insert(client, {
          id: streamId(),
          workspaceId: wsId,
          type: "thread",
          parentStreamId: outsideId,
          rootStreamId: outsideId,
          parentAnchorId: anchor,
          visibility: "private",
          companionMode: "off",
          createdBy: ownerId,
          displayName: "Elsewhere",
        })
      }
      const siblingAnchor = messageId()
      await MessageRepository.insert(client, {
        workspaceId: wsId,
        id: siblingAnchor,
        streamId: rootId,
        sequence: 3n,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Another root message"),
      })
      for (const [id, anchor, displayName] of [
        [threadId, anchorId, undefined],
        [streamId(), siblingAnchor, "Tree sibling"],
      ]) {
        await StreamRepository.insert(client, {
          id: id!,
          workspaceId: wsId,
          type: "thread",
          parentStreamId: rootId,
          rootStreamId: rootId,
          parentAnchorId: anchor!,
          visibility: "private",
          companionMode: "off",
          createdBy: ownerId,
          displayName,
        })
      }
      await MessageRepository.insert(client, {
        workspaceId: wsId,
        id: replyId,
        streamId: threadId,
        sequence: 4n,
        authorId: ownerId,
        authorType: "user",
        contentJson: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "watering is in " },
                { type: "channelLink", attrs: { id: outsideId, slug: "secret-plans" } },
                { type: "text", text: ` per ${prUrl}` },
              ],
            },
          ],
        },
        contentMarkdown: `watering is in [#secret-plans](channel:${outsideId}) per ${prUrl}`,
      })
      await seedCompletedLinkPreview(client, {
        workspaceId: wsId,
        messageId: replyId,
        url: prUrl,
        title: "Rotate the prod password",
      })
    })
    let seen: { linksOutside: boolean; mentionsSlug: boolean; preview: boolean; existingTitles: string[] } | null = null
    const service = buildService(async (input) => {
      seen = {
        linksOutside: input.context.includes(outsideId),
        mentionsSlug: input.context.includes("#secret-plans"),
        preview: input.context.includes("Rotate the prod password"),
        existingTitles: input.existingTitles,
      }
      return { action: "rename", title: "Moon soil watering" }
    })

    await service.evaluate(
      { workspaceId: wsId, targetKind: "stream", targetId: threadId, initiatingUserId: ownerId },
      "job_shared_thread"
    )

    expect(seen).toEqual({
      linksOutside: false,
      mentionsSlug: true,
      preview: false,
      existingTitles: ["Tree sibling"],
    })
  })

  test("should name an aside from the host message it hangs off", async () => {
    const { ownerId, wsId, stream } = await createScratchpad(0)
    const hostMessage = messageId()
    const aside = streamId()
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: wsId,
        id: hostMessage,
        streamId: stream.id,
        sequence: 1n,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Plant the moon beans before frost"),
      })
      await StreamRepository.insert(client, {
        id: aside,
        workspaceId: wsId,
        type: "aside",
        visibility: "private",
        companionMode: "off",
        parentStreamId: stream.id,
        parentAnchorId: hostMessage,
        createdBy: ownerId,
      })
      await StreamMemberRepository.insert(client, wsId, aside, ownerId)
      await MessageRepository.insert(client, {
        workspaceId: wsId,
        id: messageId(),
        streamId: aside,
        sequence: 1n,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("What does this mean?"),
      })
    })
    let context = ""
    const service = buildService(async (input) => {
      context = input.context
      return { action: "rename", title: "Moon bean timing" }
    })

    await service.evaluate(
      { workspaceId: wsId, targetKind: "stream", targetId: aside, initiatingUserId: ownerId },
      "job_aside_anchor"
    )

    expect(context).toContain("Plant the moon beans before frost")
  })

  test("should not show another member's aside titles to the namer when naming an aside", async () => {
    const { ownerId, wsId } = await createScratchpad(0)
    const otherId = userId()
    const target = streamId()
    await withTransaction(pool, async (client) => {
      const other = (await addTestMember(client, wsId, otherId)).id
      for (const [id, createdBy, displayName] of [
        [target, ownerId, undefined],
        [streamId(), ownerId, "My own aside"],
        [streamId(), other, "Their private aside"],
      ] as const) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: wsId,
          type: "aside",
          visibility: "private",
          companionMode: "off",
          createdBy,
          ...(displayName ? { displayName, displayNameSource: "generated" as const } : {}),
        })
      }
      await StreamMemberRepository.insert(client, wsId, target, ownerId)
      await MessageRepository.insert(client, {
        workspaceId: wsId,
        id: messageId(),
        streamId: target,
        sequence: 1n,
        authorId: ownerId,
        authorType: "user",
        ...testMessageContent("Aside about lunar gardening"),
      })
    })
    const seen: { existingTitles: string[] | null } = { existingTitles: null }
    const service = buildService(async (input) => {
      seen.existingTitles = input.existingTitles
      return { action: "rename", title: "Lunar gardening" }
    })

    await service.evaluate(
      { workspaceId: wsId, targetKind: "stream", targetId: target, initiatingUserId: ownerId },
      "job_aside"
    )

    expect(seen.existingTitles).toEqual(["My own aside"])
  })

  test("a manual rename during evaluation invalidates the generated result", async () => {
    const { ownerId, wsId, stream } = await createScratchpad()
    const service = buildService(async () => {
      await StreamRepository.updateDisplayName(pool, {
        workspaceId: wsId,
        streamId: stream.id,
        displayName: "My garden notes",
        source: "explicit",
        updatedByUserId: ownerId,
      })
      return { action: "rename", title: "Stale model title" }
    })

    expect(
      await service.evaluate(
        { workspaceId: wsId, targetKind: "stream", targetId: stream.id, initiatingUserId: ownerId },
        "job_manual"
      )
    ).toEqual({ status: "stale" })
    expect(await StreamRepository.findById(pool, wsId, stream.id)).toMatchObject({
      displayName: "My garden notes",
      displayNameSource: "explicit",
      displayNameRevision: 1,
    })
  })

  test("two jobs for one checkpoint make one model call", async () => {
    const { ownerId, wsId, stream } = await createScratchpad()
    let calls = 0
    let startEvaluation: (() => void) | undefined
    const evaluationStarted = new Promise<void>((resolve) => {
      startEvaluation = resolve
    })
    let finishEvaluation: (() => void) | undefined
    const evaluationGate = new Promise<void>((resolve) => {
      finishEvaluation = resolve
    })
    const scheduled: Date[] = []
    const service = buildService(async () => {
      calls += 1
      startEvaluation?.()
      await evaluationGate
      return { action: "rename", title: "One model title" }
    }, scheduled)

    const first = service.evaluate(
      { workspaceId: wsId, targetKind: "stream", targetId: stream.id, initiatingUserId: ownerId },
      "job_a"
    )
    await evaluationStarted
    const second = await service.evaluate(
      { workspaceId: wsId, targetKind: "stream", targetId: stream.id, initiatingUserId: ownerId },
      "job_b"
    )
    finishEvaluation?.()
    await first

    expect({ calls, secondStatus: second.status, scheduled: scheduled.length }).toEqual({
      calls: 1,
      secondStatus: "requeued",
      scheduled: 1,
    })
  })

  test("an archive during provider evaluation prevents the generated title CAS", async () => {
    const { ownerId, wsId, stream } = await createScratchpad()
    let providerStarted!: () => void
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve
    })
    let releaseProvider!: () => void
    const release = new Promise<void>((resolve) => {
      releaseProvider = resolve
    })
    const service = buildService(async () => {
      providerStarted()
      await release
      return { action: "rename", title: "Must not land" }
    })

    const evaluation = service.evaluate(
      { workspaceId: wsId, targetKind: "stream", targetId: stream.id, initiatingUserId: ownerId },
      "job_archive_race"
    )
    await started
    await pool.query("UPDATE streams SET archived_at=NOW() WHERE id=$1", [stream.id])
    releaseProvider()

    expect(await evaluation).toEqual({ status: "stale" })
    expect(await StreamRepository.findById(pool, wsId, stream.id)).toMatchObject({
      displayName: null,
      displayNameRevision: 0,
    })
  })
})
