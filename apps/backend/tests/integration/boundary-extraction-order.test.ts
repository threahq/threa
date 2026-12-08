/**
 * A root stream's messages are placed one at a time, in written order, through the real outbox handler, queue and
 * worker; different root streams do not wait for each other. Real schema (INV-68).
 */

import { describe, test, expect, beforeAll, afterAll, afterEach, spyOn } from "bun:test"
import { Pool } from "pg"
import {
  OutboxRepository,
  QueueFairness,
  QueueManager,
  QueueRepository,
  QueueTiers,
  TokenPoolRepository,
  logger,
  type OutboxEvent,
} from "@threahq/backend-common"
import {
  BoundaryExtractionHandler,
  BoundaryExtractionService,
  ConversationRepository,
  StubBoundaryExtractor,
  createBoundaryExtractionWorker,
  createConversationAssigner,
  deferWaitingPlacement,
  unpinnedResidency,
  type BoundaryExtractor,
  type ExtractionContext,
  type SplitContext,
} from "@threahq/memory"
import { withTransaction, addTestMember, setupIsolatedTestDatabase, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository, StreamMemberRepository } from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { createThreaMemoryHost } from "../../src/features/memos"
import { sql } from "../../src/db"
import { JobQueues, type JobDataMap } from "../../src/lib/queue"
import { userId, workspaceId, streamId } from "../../src/lib/id"

/** Stands in for model latency, so placements that overlap would be seen overlapping. */
const PLACEMENT_MS = 25

class RecordingExtractor implements BoundaryExtractor {
  readonly log: string[] = []
  readonly failing = new Set<string>()
  private readonly gates = new Map<string, Promise<void>>()
  private readonly stub = new StubBoundaryExtractor()

  hold(messageId: string): () => void {
    let release = () => {}
    this.gates.set(messageId, new Promise<void>((resolve) => (release = resolve)))
    return release
  }

  async extract(context: ExtractionContext) {
    const id = context.newMessage.id
    this.log.push(`start ${id}`)
    try {
      await this.gates.get(id)
      await Bun.sleep(PLACEMENT_MS)
      if (this.failing.has(id)) throw new Error("synthetic extractor failure")
      return await this.stub.extract(context)
    } finally {
      this.log.push(`end ${id}`)
    }
  }

  splitConversation(context: SplitContext) {
    return this.stub.splitConversation(context)
  }

  reset() {
    this.log.length = 0
    this.failing.clear()
    this.gates.clear()
  }
}

class DrivenBoundaryExtractionHandler extends BoundaryExtractionHandler {
  drainOutbox(): Promise<void> {
    return this.processEvents()
  }

  run(event: OutboxEvent): Promise<void> {
    return this.processEvent(event)
  }
}

async function until(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await Bun.sleep(25)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

const placementLog = (ids: string[]) => ids.flatMap((id) => [`start ${id}`, `end ${id}`])

describe("boundary extraction order", () => {
  const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })
  let pool: Pool
  let cleanupDatabase: () => Promise<void>
  let eventService: EventService
  let extractor: RecordingExtractor
  let sender: QueueManager<JobDataMap>
  let handler: DrivenBoundaryExtractionHandler
  let jobQueue: QueueManager<JobDataMap> | null = null
  let testWorkspaceId: string
  let authorId: string
  let channelA: string
  let channelB: string

  const send = async (stream: string, text: string) => {
    const sent = await eventService.createMessageReturningConversationInternal({
      workspaceId: testWorkspaceId,
      streamId: stream,
      authorId,
      authorType: "user",
      ...testMessageContent(text),
    })
    return sent.message.id
  }

  /**
   * A waiting message sleeps the production ten minutes unless `waitFallbackMs` shortens it, so a line that moves
   * within a test's timeout moved because each message woke the next.
   */
  const startQueue = (options: { maxRetries?: number; waitFallbackMs?: number } = {}) => {
    jobQueue = new QueueManager<JobDataMap>({
      pool,
      queueRepository: QueueRepository,
      tokenPoolRepository: TokenPoolRepository,
      deferFor: (error) => {
        const wait = deferWaitingPlacement(error)
        return wait === null ? null : (options.waitFallbackMs ?? wait)
      },
      pollIntervalMs: 25,
      refillDebounceMs: 10,
      baseBackoffMs: 10,
      processingConcurrency: 3,
      maxRetries: options.maxRetries,
      tiers: { [QueueTiers.LIGHT]: { maxActiveTokens: 4 } },
    })
    jobQueue.registerHandler(
      JobQueues.BOUNDARY_EXTRACT,
      createBoundaryExtractionWorker({ pool, service: new BoundaryExtractionService(pool, extractor, memoryHost) }),
      { tier: QueueTiers.LIGHT, fairness: QueueFairness.NONE }
    )
    jobQueue.start()
  }

  const pendingJobs = async () => {
    const result = await pool.query<{ count: number }>(sql`
      SELECT COUNT(*)::int AS count FROM queue_messages
      WHERE workspace_id = ${testWorkspaceId} AND queue_name = ${JobQueues.BOUNDARY_EXTRACT}
        AND completed_at IS NULL AND dlq_at IS NULL
    `)
    return result.rows[0]!.count
  }

  const waitIdle = () => until(async () => (await pendingJobs()) === 0, "boundary extraction jobs to finish")

  const line = async () => {
    const result = await pool.query<{ message_id: string; root_stream_id: string }>(sql`
      SELECT message_id, root_stream_id FROM boundary_pending_messages
      WHERE workspace_id = ${testWorkspaceId}
      ORDER BY position
    `)
    return result.rows.map((row) => ({ messageId: row.message_id, rootStreamId: row.root_stream_id }))
  }

  const jobOf = async (messageId: string) => {
    const result = await pool.query<{ last_error: string | null; completed_at: Date | null; dlq_at: Date | null }>(sql`
      SELECT last_error, completed_at, dlq_at FROM queue_messages
      WHERE workspace_id = ${testWorkspaceId} AND queue_name = ${JobQueues.BOUNDARY_EXTRACT}
        AND payload->>'messageId' = ${messageId}
    `)
    return result.rows
  }

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("boundary_order")
    pool = isolated.pool
    cleanupDatabase = isolated.cleanup
    testWorkspaceId = workspaceId()
    authorId = userId()
    channelA = streamId()
    channelB = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Order Workspace",
        slug: `order-ws-${testWorkspaceId}`,
        createdBy: authorId,
      })
      authorId = (await addTestMember(client, testWorkspaceId, authorId)).id
      for (const id of [channelA, channelB]) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility: "private",
          companionMode: "off",
          createdBy: authorId,
        })
        await StreamMemberRepository.insert(client, testWorkspaceId, id, authorId)
      }
    })

    eventService = new EventService(pool, createConversationAssigner(memoryHost))
    extractor = new RecordingExtractor()
    // Jobs land in the shared queue table; whichever started manager claims them.
    sender = new QueueManager<JobDataMap>({
      pool,
      queueRepository: QueueRepository,
      tokenPoolRepository: TokenPoolRepository,
    })
    handler = new DrivenBoundaryExtractionHandler(pool, sender, memoryHost.streams)
    await handler.ensureListener()
  }, 120_000)

  afterAll(async () => {
    await cleanupDatabase()
  }, 120_000)

  afterEach(async () => {
    await jobQueue?.stop()
    jobQueue = null
    await withTransaction(pool, async (client) => {
      await client.query("DELETE FROM boundary_pending_messages")
      await client.query("DELETE FROM queue_messages")
      await client.query("DELETE FROM queue_tokens")
      await client.query("DELETE FROM message_conversation_state")
      await client.query("DELETE FROM outbox")
      await client.query("DELETE FROM conversations")
      await client.query("DELETE FROM stream_events")
      await client.query("DELETE FROM messages")
      await client.query(sql`DELETE FROM streams WHERE type = 'thread'`)
    })
    extractor.reset()
  })

  const enqueueWritten = () => handler.drainOutbox()

  test("a burst in one channel is placed one message at a time, in written order, and leaves the line empty", async () => {
    const ids: string[] = []
    for (let i = 1; i <= 5; i++) ids.push(await send(channelA, `Burst message ${i}`))
    await enqueueWritten()
    const lineBefore = await line()

    startQueue()
    await waitIdle()

    expect({ lineBefore, placements: extractor.log, lineAfter: await line() }).toEqual({
      lineBefore: ids.map((messageId) => ({ messageId, rootStreamId: channelA })),
      placements: placementLog(ids),
      lineAfter: [],
    })
  }, 60_000)

  test("a blocked head in one channel does not hold another channel, and each stays in its own order", async () => {
    const a1 = await send(channelA, "Channel A first")
    const b1 = await send(channelB, "Channel B first")
    const a2 = await send(channelA, "Channel A second")
    const b2 = await send(channelB, "Channel B second")
    const releaseA1 = extractor.hold(a1)
    await enqueueWritten()

    startQueue()
    await until(
      async () => extractor.log.includes(`end ${b2}`) && (await jobOf(a2))[0]?.last_error != null,
      "channel B to be placed and A2 deferred while A1 is held"
    )
    const whileHeld = {
      started: [...extractor.log.filter((entry) => entry.startsWith("start"))].sort(),
      a2Waiting: (await jobOf(a2)).map((job) => job.last_error),
    }
    releaseA1()
    await waitIdle()

    expect({
      whileHeld,
      channelA: extractor.log.filter((entry) => entry.endsWith(a1) || entry.endsWith(a2)),
      channelB: extractor.log.filter((entry) => entry.endsWith(b1) || entry.endsWith(b2)),
      lineAfter: await line(),
    }).toEqual({
      whileHeld: {
        started: [`start ${a1}`, `start ${b1}`, `start ${b2}`].sort(),
        a2Waiting: [`Placement waits its turn in root stream ${channelA}`],
      },
      channelA: placementLog([a1, a2]),
      channelB: placementLog([b1, b2]),
      lineAfter: [],
    })
  }, 60_000)

  test("a thread reply waits in its channel's line", async () => {
    const anchor = await send(channelA, "Anchor in the channel")
    const threadId = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: threadId,
        workspaceId: testWorkspaceId,
        type: "thread",
        visibility: "private",
        companionMode: "off",
        createdBy: authorId,
        parentStreamId: channelA,
        parentAnchorId: anchor,
        rootStreamId: channelA,
      })
    })
    const reply = await send(threadId, "Reply in the thread")
    const releaseAnchor = extractor.hold(anchor)
    await enqueueWritten()
    const lineBefore = await line()

    startQueue()
    await until(async () => (await jobOf(reply))[0]?.last_error != null, "the thread reply to be deferred")
    const replyWhileHeld = await jobOf(reply)
    releaseAnchor()
    await waitIdle()

    const replyConversations = await ConversationRepository.findByMessageId(pool, testWorkspaceId, reply)
    expect({
      lineBefore,
      replyWhileHeld: replyWhileHeld.map((job) => ({
        lastError: job.last_error,
        completed: job.completed_at !== null,
      })),
      replyPlaced: replyConversations.length > 0,
      lineAfter: await line(),
    }).toEqual({
      lineBefore: [
        { messageId: anchor, rootStreamId: channelA },
        { messageId: reply, rootStreamId: channelA },
      ],
      replyWhileHeld: [{ lastError: `Placement waits its turn in root stream ${channelA}`, completed: false }],
      replyPlaced: true,
      lineAfter: [],
    })
  }, 60_000)

  test("a dead-lettered head stops holding the line, and its row is swept once the next message is placed", async () => {
    const head = await send(channelA, "Head that cannot be placed")
    const next = await send(channelA, "Next in line")
    extractor.failing.add(head)
    const releaseNext = extractor.hold(next)
    await enqueueWritten()

    // A dead head wakes nobody: the next message finds the line clear when its own sleep ends.
    startQueue({ maxRetries: 2, waitFallbackMs: 20 })
    await until(() => extractor.log.includes(`start ${next}`), "the next message to start once the head is dead")
    const lineWhilePlacingNext = await line()
    releaseNext()
    await waitIdle()

    const [headJob] = await jobOf(head)
    const [nextJob] = await jobOf(next)
    expect({
      headDeadLettered: headJob!.dlq_at !== null,
      nextCompleted: nextJob!.completed_at !== null,
      placements: extractor.log,
      lineWhilePlacingNext,
      lineAfter: await line(),
    }).toEqual({
      headDeadLettered: true,
      nextCompleted: true,
      placements: [...placementLog([head, head]), ...placementLog([next])],
      lineWhilePlacingNext: [
        { messageId: head, rootStreamId: channelA },
        { messageId: next, rootStreamId: channelA },
      ],
      lineAfter: [],
    })
  }, 60_000)

  test("a row whose job completed without leaving the line, as an old worker leaves it, holds nothing and is swept", async () => {
    const stale = await send(channelA, "Placed by the previous deploy's worker")
    const next = await send(channelA, "Next after the stale row")
    await enqueueWritten()
    const [claimed] = await QueueRepository.batchClaimMessages(pool, {
      queueName: JobQueues.BOUNDARY_EXTRACT,
      workspaceId: testWorkspaceId,
      claimedBy: "worker_previous_deploy",
      claimedAt: new Date(),
      claimedUntil: new Date(Date.now() + 60_000),
      now: new Date(),
      limit: 1,
    })
    await QueueRepository.complete(pool, {
      messageId: claimed!.id,
      claimedBy: "worker_previous_deploy",
      completedAt: new Date(),
    })
    const lineBefore = await line()

    startQueue()
    await waitIdle()

    expect({
      completedByPreviousDeploy: (claimed!.payload as { messageId: string }).messageId,
      lineBefore,
      placements: extractor.log,
      lineAfter: await line(),
    }).toEqual({
      completedByPreviousDeploy: stale,
      lineBefore: [
        { messageId: stale, rootStreamId: channelA },
        { messageId: next, rootStreamId: channelA },
      ],
      placements: placementLog([next]),
      lineAfter: [],
    })
  }, 60_000)

  test("a message that checks its turn while the head's departure is uncommitted is placed, not sent back to sleep", async () => {
    const head = await send(channelA, "Head, leaving the line")
    const next = await send(channelA, "Checks its turn while the head leaves")
    await enqueueWritten()
    const nextJob = await pool.query<{ id: string }>(sql`
      SELECT queue_message_id AS id FROM boundary_pending_messages
      WHERE workspace_id = ${testWorkspaceId} AND message_id = ${next}
    `)
    const worker = createBoundaryExtractionWorker({
      pool,
      service: new BoundaryExtractionService(pool, extractor, memoryHost),
    })
    const leaving = await pool.connect()
    await leaving.query("BEGIN")
    await leaving.query(sql`
      DELETE FROM boundary_pending_messages WHERE workspace_id = ${testWorkspaceId} AND message_id = ${head}
    `)

    const outcome = worker({
      id: nextJob.rows[0]!.id,
      name: JobQueues.BOUNDARY_EXTRACT,
      data: { messageId: next, streamId: channelA, workspaceId: testWorkspaceId },
    }).then(
      () => "placed",
      (error: Error) => error.name
    )
    await leaving.query("SELECT pg_sleep(0.3)")
    await leaving.query("COMMIT")
    leaving.release()

    expect({ outcome: await outcome, placements: extractor.log, line: await line() }).toEqual({
      outcome: "placed",
      placements: placementLog([next]),
      line: [],
    })
  }, 60_000)

  test("a message that joins the line while the head's departure waits behind a turn check is woken", async () => {
    const head = await send(channelA, "Head, about to leave the line")
    await enqueueWritten()
    const headRow = await pool.query<{ position: string }>(sql`
      SELECT position FROM boundary_pending_messages
      WHERE workspace_id = ${testWorkspaceId} AND message_id = ${head}
    `)
    const service = new BoundaryExtractionService(pool, extractor, memoryHost)
    // Holds the head's row the way a turn check does.
    const checking = await pool.connect()
    await checking.query("BEGIN")
    await checking.query(sql`
      SELECT 1 FROM boundary_pending_messages
      WHERE workspace_id = ${testWorkspaceId} AND message_id = ${head}
      FOR SHARE
    `)

    const left = service.leaveLine(testWorkspaceId, {
      rootStreamId: channelA,
      position: headRow.rows[0]!.position,
      waits: false,
    })
    await until(async () => {
      const waiting = await pool.query(sql`
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query LIKE '%boundary_pending_messages%'
      `)
      return (waiting.rowCount ?? 0) > 0
    }, "the departure to wait on the head's row")
    const joined = await send(channelA, "Joins while the head is leaving")
    await enqueueWritten()
    // As its own turn check leaves it: asleep for the fallback.
    await pool.query(sql`
      UPDATE queue_messages SET process_after = NOW() + INTERVAL '10 minutes'
      WHERE workspace_id = ${testWorkspaceId} AND payload->>'messageId' = ${joined}
    `)
    await checking.query("COMMIT")
    checking.release()
    await left

    const joinedJob = await pool.query<{ due: boolean }>(sql`
      SELECT process_after <= NOW() AS due FROM queue_messages
      WHERE workspace_id = ${testWorkspaceId} AND payload->>'messageId' = ${joined}
    `)
    expect({ joinedIsDue: joinedJob.rows[0]!.due, line: await line() }).toEqual({
      joinedIsDue: true,
      line: [{ messageId: joined, rootStreamId: channelA }],
    })
  }, 60_000)

  test("a job enqueued without a line row, as by the previous deploy, is placed", async () => {
    const id = await send(channelA, "Queued by the previous deploy")

    await sender.send(JobQueues.BOUNDARY_EXTRACT, { messageId: id, streamId: channelA, workspaceId: testWorkspaceId })
    startQueue()
    await waitIdle()

    expect({
      placements: extractor.log,
      placed: (await ConversationRepository.findByMessageId(pool, testWorkspaceId, id)).length,
      lineAfter: await line(),
    }).toEqual({ placements: placementLog([id]), placed: 1, lineAfter: [] })
  }, 60_000)

  test("a job whose message was enqueued again after it left the line leaves the newer job's row", async () => {
    const id = await send(channelA, "Enqueued twice")
    const [event] = (await OutboxRepository.fetchAfterId(pool, 0n, 100)).filter(
      (candidate) => candidate.eventType === "message:created"
    )
    await enqueueWritten()
    const earlier = await pool.query<{ id: string }>(sql`
      SELECT id FROM queue_messages
      WHERE workspace_id = ${testWorkspaceId} AND queue_name = ${JobQueues.BOUNDARY_EXTRACT}
    `)
    await pool.query(sql`DELETE FROM boundary_pending_messages WHERE workspace_id = ${testWorkspaceId}`)
    await handler.run(event!)

    const worker = createBoundaryExtractionWorker({
      pool,
      service: new BoundaryExtractionService(pool, extractor, memoryHost),
    })
    await worker({
      id: earlier.rows[0]!.id,
      name: JobQueues.BOUNDARY_EXTRACT,
      data: { messageId: id, streamId: channelA, workspaceId: testWorkspaceId },
    })

    expect({ jobs: (await jobOf(id)).length, line: await line() }).toEqual({
      jobs: 2,
      line: [{ messageId: id, rootStreamId: channelA }],
    })
  }, 60_000)

  test("a message whose stream row is gone joins no line, queues no job, and says why", async () => {
    const id = await send(channelA, "Its stream vanished before dispatch")
    const [event] = (await OutboxRepository.fetchAfterId(pool, 0n, 100)).filter(
      (outboxEvent) => outboxEvent.eventType === "message:created"
    )
    const missingStreamId = streamId()
    const warn = spyOn(logger, "warn")

    try {
      await handler.run({ ...event!, payload: { ...(event!.payload as object), streamId: missingStreamId } })
      expect({
        line: await line(),
        jobs: (await jobOf(id)).length,
        warned: warn.mock.calls.filter(([fields]) => (fields as { streamId?: string }).streamId === missingStreamId),
      }).toEqual({
        line: [],
        jobs: 0,
        warned: [
          [
            { streamId: missingStreamId, messageId: id },
            "Boundary extraction skipped: the message's stream is missing",
          ],
        ],
      })
    } finally {
      warn.mockRestore()
    }
  }, 60_000)

  test("a redelivered outbox event while the row exists keeps one row at its position and one job", async () => {
    const first = await send(channelA, "Delivered twice")
    const second = await send(channelA, "Delivered once")
    const [firstEvent] = (await OutboxRepository.fetchAfterId(pool, 0n, 100)).filter(
      (event) => event.eventType === "message:created"
    )
    await enqueueWritten()

    await handler.run(firstEvent!)

    expect({
      line: await line(),
      firstJobs: (await jobOf(first)).length,
      secondJobs: (await jobOf(second)).length,
    }).toEqual({
      line: [
        { messageId: first, rootStreamId: channelA },
        { messageId: second, rootStreamId: channelA },
      ],
      firstJobs: 1,
      secondJobs: 1,
    })
  }, 60_000)
})
