import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import type { Server } from "socket.io"
import { withClient, setupTestDatabase } from "./setup"
import { AgentSessionRepository, TraceEmitter, createSessionTraceProjector } from "../../src/features/agents"
import { streamId, sessionId, personaId, messageId, stepId, workspaceId } from "../../src/lib/id"
import { AgentStepTypes, AgentToolNames, type AgentToolEffect, AgentSessionStatuses } from "@threahq/types"

const SETTINGS_EFFECTS: AgentToolEffect[] = [
  { kind: "settings", label: "Theme", target: "theme", before: "light", after: "dark" },
  { kind: "settings", label: "Timezone", target: "timezone", before: "Europe/Stockholm", after: "Asia/Tokyo" },
]

describe("agent step effects", () => {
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

  async function seedSession(client: Parameters<typeof AgentSessionRepository.insert>[0], id: string) {
    await AgentSessionRepository.insert(client, {
      id,
      workspaceId: testWorkspaceId,
      streamId: streamId(),
      personaId: personaId(),
      triggerMessageId: messageId(),
      status: AgentSessionStatuses.RUNNING,
    })
  }

  test("effects round-trip through updateStep and back out of the repo", async () => {
    const testSessionId = sessionId()
    const testStepId = stepId()

    await withClient(pool, async (client) => {
      await seedSession(client, testSessionId)
      await AgentSessionRepository.upsertStep(client, testWorkspaceId, {
        id: testStepId,
        sessionId: testSessionId,
        stepNumber: 1,
        stepType: AgentStepTypes.TOOL_CALL,
        startedAt: new Date("2026-07-28T09:00:00Z"),
      })

      const patched = await AgentSessionRepository.updateStep(client, testWorkspaceId, testStepId, {
        effects: SETTINGS_EFFECTS,
      })
      expect(patched!.effects).toEqual(SETTINGS_EFFECTS)

      // Read back through a fresh SELECT, not the RETURNING row — the column has
      // to be in STEP_SELECT_FIELDS or the value exists but never loads.
      const [reloaded] = await AgentSessionRepository.findStepsBySession(client, testWorkspaceId, testSessionId)
      expect(reloaded!.effects).toEqual(SETTINGS_EFFECTS)
    })
  })

  // The verification columns shipped with this exact bug class: a retry reuses
  // step_number, so without an explicit reset attempt 2's step 1 inherits
  // attempt 1's row state — here, claiming writes this attempt never made.
  test("a retry does not inherit the previous attempt's effects", async () => {
    const testSessionId = sessionId()
    const testStepId = stepId()

    await withClient(pool, async (client) => {
      await seedSession(client, testSessionId)
      await AgentSessionRepository.upsertStep(client, testWorkspaceId, {
        id: testStepId,
        sessionId: testSessionId,
        stepNumber: 1,
        stepType: AgentStepTypes.TOOL_CALL,
        startedAt: new Date("2026-07-28T09:00:00Z"),
      })
      await AgentSessionRepository.updateStep(client, testWorkspaceId, testStepId, { effects: SETTINGS_EFFECTS })

      const retried = await AgentSessionRepository.upsertStep(client, testWorkspaceId, {
        id: stepId(),
        sessionId: testSessionId,
        stepNumber: 1,
        stepType: AgentStepTypes.THINKING,
        startedAt: new Date("2026-07-28T09:05:00Z"),
      })

      expect(retried.effects).toBeUndefined()
    })
  })
  describe("driven through the projector", () => {
    test("a tool:complete carrying effects persists them and ships them in the completed frame", async () => {
      const testSessionId = sessionId()
      await seedSession(pool, testSessionId)

      const emits: Array<{ event: string; payload: Record<string, unknown> }> = []
      const io = {
        to: () => io,
        emit: (event: string, payload: Record<string, unknown>) => {
          emits.push({ event, payload })
        },
      } as unknown as Server

      const trace = new TraceEmitter({ io, pool }).forSession({
        sessionId: testSessionId,
        workspaceId: testWorkspaceId,
        streamId: "stream_1",
        triggerMessageId: "msg_1",
        personaName: "Ariadne",
      })
      const projector = createSessionTraceProjector(trace)

      await projector.handle({
        type: "tool:start",
        toolCallId: "tc_1",
        toolName: AgentToolNames.UPDATE_USER_SETTINGS,
        stepType: AgentStepTypes.TOOL_CALL,
        input: {},
      })
      await projector.handle({
        type: "tool:complete",
        toolCallId: "tc_1",
        toolName: AgentToolNames.UPDATE_USER_SETTINGS,
        input: {},
        output: "{}",
        durationMs: 1000,
        trace: { stepType: AgentStepTypes.TOOL_CALL, content: "done", effects: SETTINGS_EFFECTS },
      })

      const [persisted] = await AgentSessionRepository.findStepsBySession(pool, testWorkspaceId, testSessionId)
      expect(persisted!.effects).toEqual(SETTINGS_EFFECTS)

      const completed = emits.find((e) => e.event === "agent_session:step:completed")
      expect((completed?.payload as { step: { effects?: AgentToolEffect[] } }).step.effects).toEqual(SETTINGS_EFFECTS)
    })
  })
})
