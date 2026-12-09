import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { Server } from "socket.io"
import { AuthorTypes, SubagentFailureReasons, SubagentStatuses, AgentSessionStatuses } from "@threahq/types"
import { withCompanionSession } from "../../src/features/agents/companion"
import { AgentSessionRepository } from "../../src/features/agents"
import { createOrphanSessionCleanup } from "../../src/features/agents/orphan-session-cleanup"
import { StreamEventRepository } from "../../src/features/streams"
import { SubagentService } from "../../src/features/subagents"
import { messageId } from "../../src/lib/id"
import { setupIsolatedTestDatabase } from "./setup"
import { createParams, createSubagentTestContext, type SubagentTestContext } from "./subagent-support"

let pool: Pool
let cleanup: () => Promise<void>
let ctx: SubagentTestContext
let subagentService: SubagentService

const io = { to: () => ({ emit: () => {} }) } as unknown as Server

beforeAll(async () => {
  const db = await setupIsolatedTestDatabase("subagent-session-failure")
  pool = db.pool
  cleanup = db.cleanup
  ctx = await createSubagentTestContext(pool, "sessionfail")
  subagentService = new SubagentService({ pool, streamService: ctx.streamService })
})

afterAll(async () => {
  await cleanup()
})

async function statusEvents(streamId: string) {
  return StreamEventRepository.list(pool, ctx.workspaceId, streamId, { types: ["subagent:status_changed"] })
}

describe("terminal turn failure", () => {
  test("a turn that throws in the subagent thread settles the run and patches the card", async () => {
    const channel = await ctx.createChannel({ slug: "turn-failure" })
    const { run, threadStreamId } = await subagentService.create(createParams(ctx, channel.id))

    const result = await withCompanionSession(
      {
        pool,
        triggerMessageId: `subagent_${run.id}`,
        streamId: threadStreamId,
        rootStreamId: channel.id,
        personaId: ctx.persona.id,
        personaName: ctx.persona.name,
        workspaceId: ctx.workspaceId,
        serverId: "test-server",
        initialSequence: 0n,
        onTerminalFailure: async (db) => {
          await subagentService.failByThreadStreamInTransaction(db, {
            workspaceId: ctx.workspaceId,
            threadStreamId,
            reason: SubagentFailureReasons.TURN_FAILED,
          })
        },
      },
      async () => {
        throw new Error("provider exploded")
      }
    )

    expect(result).toMatchObject({ status: "failed", willRetry: false })
    const settled = await subagentService.getById({ workspaceId: ctx.workspaceId, id: run.id })
    expect(settled).toMatchObject({ status: SubagentStatuses.FAILED })
    expect(settled?.statusNote).toBe(SubagentFailureReasons.TURN_FAILED)

    const patches = await statusEvents(channel.id)
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({
      actorType: AuthorTypes.SYSTEM,
      payload: { subagentId: run.id, status: SubagentStatuses.FAILED },
    })
    expect(
      await StreamEventRepository.list(pool, ctx.workspaceId, threadStreamId, { types: ["agent_session:failed"] })
    ).toHaveLength(1)
  })
})

describe("orphaned runtime", () => {
  test("the orphan sweep fails the run whose session it reaps", async () => {
    const channel = await ctx.createChannel({ slug: "orphan" })
    const { run, threadStreamId } = await subagentService.create(createParams(ctx, channel.id))
    const session = await AgentSessionRepository.insert(pool, {
      workspaceId: ctx.workspaceId,
      id: `sess_orphan_${run.id.slice(-8)}`,
      streamId: threadStreamId,
      personaId: ctx.persona.id,
      triggerMessageId: messageId(),
      status: AgentSessionStatuses.RUNNING,
    })
    await pool.query(`UPDATE agent_sessions SET heartbeat_at = NOW() - interval '10 minutes' WHERE id = $1`, [
      session.id,
    ])

    const sweep = createOrphanSessionCleanup(pool, io, {
      intervalMs: 3_600_000,
      staleThresholdSeconds: 60,
      onSessionFailed: (tx, failed) =>
        subagentService
          .failByThreadStreamInTransaction(tx, {
            workspaceId: failed.workspaceId,
            threadStreamId: failed.streamId,
            reason: SubagentFailureReasons.SESSION_ORPHANED,
          })
          .then(() => undefined),
    })
    sweep.start()
    try {
      await waitFor(async () => {
        const row = await subagentService.getById({ workspaceId: ctx.workspaceId, id: run.id })
        return row?.status === SubagentStatuses.FAILED
      })
    } finally {
      sweep.stop()
    }

    expect(await AgentSessionRepository.findById(pool, ctx.workspaceId, session.id)).toMatchObject({
      status: AgentSessionStatuses.FAILED,
    })
    expect(await subagentService.getById({ workspaceId: ctx.workspaceId, id: run.id })).toMatchObject({
      status: SubagentStatuses.FAILED,
      statusNote: SubagentFailureReasons.SESSION_ORPHANED,
    })
    expect(await statusEvents(channel.id)).toHaveLength(1)
  })
})

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error("Timed out waiting for condition")
}
