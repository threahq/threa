import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { FollowUpStatuses } from "@threahq/types"
import { setupTestDatabase } from "./setup"
import { AgentFollowUpRepository } from "../../src/features/agents"
import { agentFollowUpId, streamId, workspaceId } from "../../src/lib/id"

describe("AgentFollowUpRepository.markFired", () => {
  let pool: Pool
  const wsId = workspaceId()
  const stream = streamId()

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function insertDue(): Promise<string> {
    const id = agentFollowUpId()
    const inserted = await AgentFollowUpRepository.insertIfUnderCap(
      pool,
      {
        id,
        workspaceId: wsId,
        streamId: stream,
        personaId: "persona_test",
        sessionId: "session_test",
        sourceConversationId: null,
        note: "check back",
        scheduledFor: new Date(Date.now() - 60_000),
      },
      10
    )
    expect(inserted).not.toBeNull()
    return id
  }

  test("should not fire a follow-up when it was rescheduled to later before the stale tick runs", async () => {
    const rescheduled = await insertDue()
    const due = await insertDue()
    await AgentFollowUpRepository.updatePending(pool, {
      workspaceId: wsId,
      streamId: stream,
      id: rescheduled,
      note: null,
      scheduledFor: new Date(Date.now() + 3_600_000),
    })

    const staleTick = await AgentFollowUpRepository.markFired(pool, wsId, rescheduled)
    const dueTick = await AgentFollowUpRepository.markFired(pool, wsId, due)

    expect({
      staleTick,
      rescheduledStatus: (await AgentFollowUpRepository.findById(pool, wsId, rescheduled))?.status,
      dueStatus: dueTick?.status,
    }).toEqual({ staleTick: null, rescheduledStatus: FollowUpStatuses.PENDING, dueStatus: FollowUpStatuses.FIRED })
  })
})
