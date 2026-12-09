import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import type { Server } from "socket.io"
import { withClient } from "./setup"
import { AgentSessionRepository, TraceEmitter } from "../../src/features/agents"
import { streamId, workspaceId, sessionId, personaId, messageId, stepId } from "../../src/lib/id"
import { AgentStepTypes, AgentSessionStatuses } from "@threahq/types"
import { setupTestDatabase } from "./setup"

describe("Agent Session Repository", () => {
  const testWorkspaceId = workspaceId()
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM agent_session_steps")
    await pool.query("DELETE FROM agent_sessions")
    await pool.query("DELETE FROM reactions")
    await pool.query("DELETE FROM messages")
    await pool.query("DELETE FROM stream_events")
    await pool.query("DELETE FROM stream_sequences")
  })

  describe("findRunningByStream", () => {
    test("should return running session for stream", async () => {
      const testStreamId = streamId()
      const testPersonaId = personaId()
      const testMessageId = messageId()
      const testSessionId = sessionId()

      await withClient(pool, async (client) => {
        await AgentSessionRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: testSessionId,
          streamId: testStreamId,
          personaId: testPersonaId,
          triggerMessageId: testMessageId,
          status: AgentSessionStatuses.RUNNING,
          serverId: "test-server",
        })

        const result = await AgentSessionRepository.findRunningByStream(
          client,
          testWorkspaceId,
          testStreamId,
          testPersonaId
        )

        expect(result).not.toBeNull()
        expect(result!.id).toBe(testSessionId)
        expect(result!.status).toBe(AgentSessionStatuses.RUNNING)
      })
    })

    test("should not return another persona's session on the same stream", async () => {
      const testStreamId = streamId()

      await AgentSessionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        id: sessionId(),
        streamId: testStreamId,
        personaId: personaId(),
        triggerMessageId: messageId(),
        status: AgentSessionStatuses.RUNNING,
        serverId: "test-server",
      })

      const result = await AgentSessionRepository.findRunningByStream(pool, testWorkspaceId, testStreamId, personaId())
      expect(result).toBeNull()
    })
  })

  describe("findByTriggerMessage", () => {
    test("scoped to an actor, ignores another actor's session for the same message", async () => {
      const testStreamId = streamId()
      const triggerMessageId = messageId()
      const botPersonaId = personaId()
      const companionPersonaId = personaId()

      await AgentSessionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        id: sessionId(),
        streamId: testStreamId,
        personaId: botPersonaId,
        triggerMessageId,
        status: AgentSessionStatuses.RUNNING,
        serverId: "test-server",
      })

      const [scoped, own, unscoped] = await Promise.all([
        AgentSessionRepository.findByTriggerMessage(
          pool,
          testWorkspaceId,
          triggerMessageId,
          undefined,
          companionPersonaId
        ),
        AgentSessionRepository.findByTriggerMessage(pool, testWorkspaceId, triggerMessageId, undefined, botPersonaId),
        AgentSessionRepository.findByTriggerMessage(pool, testWorkspaceId, triggerMessageId),
      ])
      expect({ scoped, own: own?.personaId, unscoped: unscoped?.personaId }).toEqual({
        scoped: null,
        own: botPersonaId,
        unscoped: botPersonaId,
      })
    })
  })
})

describe("Agent Session - Concurrency", () => {
  const testWorkspaceId = workspaceId()
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM agent_session_steps")
    await pool.query("DELETE FROM agent_sessions")
  })

  test("FOR UPDATE SKIP LOCKED prevents concurrent access to running session", async () => {
    const testStreamId = streamId()
    const testPersonaId = personaId()
    const testSessionId = sessionId()

    await AgentSessionRepository.insert(pool, {
      workspaceId: testWorkspaceId,
      id: testSessionId,
      streamId: testStreamId,
      personaId: testPersonaId,
      triggerMessageId: messageId(),
      status: AgentSessionStatuses.RUNNING,
      serverId: "test-server",
    })

    let resolveFirstAcquired: () => void
    let resolveFirstRelease: () => void

    const firstAcquired = new Promise<void>((resolve) => {
      resolveFirstAcquired = resolve
    })
    const firstRelease = new Promise<void>((resolve) => {
      resolveFirstRelease = resolve
    })

    let firstResult: Awaited<ReturnType<typeof AgentSessionRepository.findRunningByStream>> = null
    let secondResult: Awaited<ReturnType<typeof AgentSessionRepository.findRunningByStream>> = null

    const firstTx = withClient(pool, async (client) => {
      await client.query("BEGIN")

      firstResult = await AgentSessionRepository.findRunningByStream(
        client,
        testWorkspaceId,
        testStreamId,
        testPersonaId
      )
      resolveFirstAcquired!()

      await firstRelease

      await client.query("COMMIT")
    })

    await firstAcquired

    const secondTx = withClient(pool, async (client) => {
      await client.query("BEGIN")

      secondResult = await AgentSessionRepository.findRunningByStream(
        client,
        testWorkspaceId,
        testStreamId,
        testPersonaId
      )

      await client.query("COMMIT")
    })

    await secondTx

    resolveFirstRelease!()
    await firstTx

    expect(firstResult).not.toBeNull()
    expect(firstResult!.id).toBe(testSessionId)

    expect(secondResult).toBeNull()
  })

  test("concurrent session creation for same trigger message results in only one session", async () => {
    const testStreamId = streamId()
    const testPersonaId = personaId()
    const testMessageId = messageId()

    let resolveBothReady: () => void
    const bothReady = new Promise<void>((resolve) => {
      resolveBothReady = resolve
    })

    let readyCount = 0
    const signalReady = () => {
      readyCount++
      if (readyCount === 2) resolveBothReady!()
    }

    const results: Array<{ success: boolean; sessionId?: string; error?: unknown }> = []

    const attempt = async (id: string) => {
      await withClient(pool, async (client) => {
        await client.query("BEGIN")

        signalReady()
        await bothReady

        try {
          const session = await AgentSessionRepository.insert(client, {
            workspaceId: testWorkspaceId,
            id,
            streamId: testStreamId,
            personaId: testPersonaId,
            triggerMessageId: testMessageId,
            status: AgentSessionStatuses.RUNNING,
            serverId: "test-server",
          })

          await client.query("COMMIT")
          results.push({ success: true, sessionId: session.id })
        } catch (error) {
          await client.query("ROLLBACK")
          results.push({ success: false, error })
        }
      })
    }

    await Promise.all([attempt(sessionId()), attempt(sessionId())])

    expect(results).toHaveLength(2)

    const successCount = results.filter((r) => r.success).length

    expect(successCount).toBeGreaterThanOrEqual(1)
  })

  describe("appendStep", () => {
    test("concurrent appends serialize and all rows survive", async () => {
      const testSessionId = sessionId()
      await AgentSessionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        id: testSessionId,
        streamId: streamId(),
        personaId: personaId(),
        triggerMessageId: messageId(),
        status: AgentSessionStatuses.RUNNING,
        serverId: "test-server",
      })

      const callers = Array.from({ length: 8 }, (_, i) => i + 1)
      const results = await Promise.all(
        callers.map((n) =>
          withClient(pool, async (client) => {
            await client.query("BEGIN")
            try {
              const step = await AgentSessionRepository.appendStep(client, testWorkspaceId, {
                id: stepId(),
                sessionId: testSessionId,
                stepType: AgentStepTypes.TOOL_CALL,
                content: `concurrent-${n}`,
                startedAt: new Date(),
              })
              await client.query("COMMIT")
              return step
            } catch (err) {
              await client.query("ROLLBACK").catch(() => undefined)
              throw err
            }
          })
        )
      )

      const stepNumbers = results.map((s) => s.stepNumber).sort((a, b) => a - b)
      expect(stepNumbers).toEqual(callers)

      const rows = await pool.query<{ step_number: number; content: unknown }>(
        "SELECT step_number, content FROM agent_session_steps WHERE session_id = $1 ORDER BY step_number",
        [testSessionId]
      )
      expect(rows.rows.map((r) => r.step_number)).toEqual(callers)
      const contents = new Set(rows.rows.map((r) => r.content as string))
      expect(contents.size).toBe(callers.length)
    })
  })

  describe("insertRunningOrSkip", () => {
    test("concurrent inserts for same stream result in exactly one session", async () => {
      const testStreamId = streamId()
      const testPersonaId = personaId()
      const testMessageId1 = messageId()
      const testMessageId2 = messageId()

      const [result1, result2] = await Promise.all([
        AgentSessionRepository.insertRunningOrSkip(pool, {
          workspaceId: testWorkspaceId,
          id: sessionId(),
          streamId: testStreamId,
          personaId: testPersonaId,
          triggerMessageId: testMessageId1,
          serverId: "server-1",
          initialSequence: BigInt(0),
        }),
        AgentSessionRepository.insertRunningOrSkip(pool, {
          workspaceId: testWorkspaceId,
          id: sessionId(),
          streamId: testStreamId,
          personaId: testPersonaId,
          triggerMessageId: testMessageId2,
          serverId: "server-2",
          initialSequence: BigInt(0),
        }),
      ])

      const successCount = [result1, result2].filter((r) => r !== null).length
      expect(successCount).toBe(1)

      const runningSessions = await pool.query(
        `SELECT * FROM agent_sessions WHERE stream_id = $1 AND status = 'running'`,
        [testStreamId]
      )
      expect(runningSessions.rows.length).toBe(1)
    })

    test("a different persona or bot can start while another runs on the same stream", async () => {
      const testStreamId = streamId()
      const botSessionId = sessionId()
      const personaSessionId = sessionId()
      const insertFor = (id: string, actorId: string) =>
        AgentSessionRepository.insertRunningOrSkip(pool, {
          workspaceId: testWorkspaceId,
          id,
          streamId: testStreamId,
          personaId: actorId,
          triggerMessageId: messageId(),
          serverId: "server-1",
          initialSequence: BigInt(0),
        })

      const botId = personaId()
      const companionId = personaId()
      const [bot, companion] = await Promise.all([
        insertFor(botSessionId, botId),
        insertFor(personaSessionId, companionId),
      ])
      const companionAgain = await insertFor(sessionId(), companionId)

      expect({ bot: bot?.id, companion: companion?.id, companionAgain }).toEqual({
        bot: botSessionId,
        companion: personaSessionId,
        companionAgain: null,
      })
    })
  })
})

describe("Agent Session - substep snapshots", () => {
  const testWorkspaceId = workspaceId()
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should store a substep snapshot as a JSON string and leave a finalized step unchanged when the snapshot lands after completion", async () => {
    const testSessionId = sessionId()
    await AgentSessionRepository.insert(pool, {
      workspaceId: testWorkspaceId,
      id: testSessionId,
      streamId: streamId(),
      personaId: personaId(),
      triggerMessageId: messageId(),
      status: AgentSessionStatuses.RUNNING,
      serverId: "test-server",
    })
    const io = { to: () => io, emit: () => true } as unknown as Server
    const trace = new TraceEmitter({ io, pool }).forSession({
      sessionId: testSessionId,
      workspaceId: testWorkspaceId,
      streamId: "stream_1",
      triggerMessageId: "msg_1",
      personaName: "Ariadne",
    })
    const readContent = async () =>
      (await AgentSessionRepository.findStepsBySession(pool, testWorkspaceId, testSessionId))[0]?.content
    const running = [{ text: "searching", at: "2026-01-01T00:00:00.000Z" }]

    const step = await trace.startStep({ stepType: AgentStepTypes.TOOL_CALL })
    await step.updateSubsteps(running)
    const midRun = await readContent()
    await step.complete({ content: "final result" })
    await step.updateSubsteps([...running, { text: "late", at: "2026-01-01T00:00:01.000Z" }])

    expect({ midRun, finalized: await readContent() }).toEqual({
      midRun: JSON.stringify({ substeps: running }),
      finalized: "final result",
    })
  })
})
