import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTransaction } from "../../src/db"
import { withTestTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamService, StreamRepository } from "../../src/features/streams"
import { setupTestDatabase } from "./setup"
import { messageId, userId, workspaceId } from "../../src/lib/id"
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
