import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { CostContext } from "@threahq/agent-runtime"
import { StreamTypes, Visibilities } from "@threahq/types"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { AccessLogService, createAiAccessLogSink } from "../../src/features/access-log"
import { ARIADNE_AGENT_ID, SessionAbortRegistry, TraceEmitter } from "../../src/features/agents"
import { PersonaAgent, type PersonaAgentDeps } from "../../src/features/agents/persona-agent"
import { messageId, streamId, userId, workspaceId } from "../../src/lib/id"

interface TelemetryCall {
  telemetry: { functionId: string; metadata?: Record<string, unknown> }
  context: CostContext
}

function makeFakeIo() {
  const target: any = { emit: () => target, to: () => target }
  return { to: () => target } as any
}

describe("AI disclosure subjects for an agent turn", () => {
  let pool: Pool
  let accessLog: AccessLogService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    accessLog = new AccessLogService({ pool })
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seed() {
    const workspace = workspaceId()
    const channel = streamId()
    const thread = streamId()
    const elsewhere = streamId()
    const anchor = messageId()
    const trigger = messageId()
    const member = await withTransaction(pool, async (client) => {
      const workosUserId = userId()
      await WorkspaceRepository.insert(client, {
        id: workspace,
        name: "Disclosure",
        slug: `disclosure-${workspace}`,
        createdBy: workosUserId,
      })
      const user = await addTestMember(client, workspace, workosUserId)
      for (const [id, slug] of [
        [channel, `planning-${channel}`],
        [elsewhere, `launch-${elsewhere}`],
      ]) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: workspace,
          type: StreamTypes.CHANNEL,
          displayName: slug,
          slug,
          visibility: Visibilities.PUBLIC,
          createdBy: user.id,
        })
        await StreamMemberRepository.insert(client, workspace, id, user.id)
      }
      await MessageRepository.insert(client, {
        workspaceId: workspace,
        id: anchor,
        streamId: channel,
        sequence: 1n,
        authorId: user.id,
        authorType: "user",
        ...testMessageContent("Should the beta ship on Thursday?"),
      })
      await StreamRepository.insert(client, {
        id: thread,
        workspaceId: workspace,
        type: StreamTypes.THREAD,
        visibility: Visibilities.PUBLIC,
        parentStreamId: channel,
        parentAnchorId: anchor,
        rootStreamId: channel,
        createdBy: user.id,
      })
      await StreamMemberRepository.insert(client, workspace, thread, user.id)
      await MessageRepository.insert(client, {
        workspaceId: workspace,
        id: trigger,
        streamId: thread,
        sequence: 1n,
        authorId: user.id,
        authorType: "user",
        ...testMessageContent("@ariadne what do we know?"),
      })
      return user
    })
    return { workspace, channel, thread, elsewhere, trigger, member }
  }

  function recordingAi() {
    const sink = createAiAccessLogSink(accessLog)
    let calls = 0
    return {
      routesFor: (model: string) => [`openrouter:${model}`],
      getLanguageModel: (id: string) => ({ id }),
      parseModel: (id: string) => ({ modelId: id, modelProvider: "openrouter", modelName: id }),
      generateTextWithTools: async ({ telemetry, context }: TelemetryCall) => {
        sink.record({
          functionId: telemetry.functionId,
          provider: "openrouter",
          modelId: "test-model",
          context,
          metadata: telemetry.metadata,
        })
        calls += 1
        if (calls === 1) {
          return {
            text: "",
            toolCalls: [{ toolCallId: "call_1", toolName: "workspace_research", input: { query: "launch status" } }],
            response: { messages: [] },
          }
        }
        return {
          text: "The launch checklist is signed off.",
          toolCalls: [],
          response: { messages: [{ role: "assistant", content: "The launch checklist is signed off." }] },
        }
      },
    }
  }

  function workspaceAgentFinding(elsewhere: string) {
    return {
      search: async () => ({
        retrievedContext: "Launch checklist is signed off.",
        sources: [],
        memos: [],
        messages: [{ id: messageId(), streamId: elsewhere, content: "Launch checklist is signed off." }],
        substeps: [],
      }),
    }
  }

  async function discloseRows(workspace: string) {
    await accessLog.drain()
    const { rows } = await pool.query<{ operation: string; subjects: Array<{ type: string; id: string }> }>(
      `SELECT operation, subjects FROM access_log
       WHERE workspace_id = $1 AND access_kind = 'disclose'
       ORDER BY occurred_at, id`,
      [workspace]
    )
    return rows.map((row) => ({
      operation: row.operation,
      streams: row.subjects
        .filter((s) => s.type === "stream")
        .map((s) => s.id)
        .sort(),
    }))
  }

  test("should name the thread's parent stream and every stream a tool result read in later disclose rows", async () => {
    const { workspace, channel, thread, elsewhere, trigger, member } = await seed()
    const deps = {
      pool,
      ai: recordingAi(),
      traceEmitter: new TraceEmitter({ io: makeFakeIo(), pool }),
      sessionAbortRegistry: new SessionAbortRegistry(),
      userPreferencesService: { getPreferences: async () => ({}) },
      workspaceAgent: workspaceAgentFinding(elsewhere),
      generalResearcher: { research: async () => ({ brief: "", sources: [], substeps: [] }) },
      searchService: {},
      conversationSummaryService: { updateForContext: async () => null },
      preparedRecall: { recall: async () => ({ outcome: "nothing_relevant" as const, memos: [] }) },
      attachmentService: {},
      memoExplorerService: {},
      storage: {},
      modelRegistry: { supportsVision: () => false, isSingleRegion: () => false, getTier: () => "standard" },
      aiResidency: { isPinned: async () => false },
      loadModelEntitlements: async () => ({ premiumModels: false, lockedModels: false }),
      createMessage: async () => ({ id: messageId() }),
      editMessage: async () => null,
      deleteMessage: async () => null,
      addReaction: async () => ({ id: "reaction_1" }),
      removeReaction: async () => null,
      createThread: async () => ({ id: streamId() }),
      scheduleFollowUp: async () => ({}),
      listFollowUps: async () => [],
      cancelFollowUp: async () => ({}),
      updateFollowUp: async () => ({}),
      loadActiveSubagentRun: async () => null,
    } as unknown as PersonaAgentDeps

    const result = await new PersonaAgent(deps).run({
      workspaceId: workspace,
      streamId: thread,
      messageId: trigger,
      personaId: ARIADNE_AGENT_ID,
      serverId: "disclosure-test",
      initiatingUserId: member.id,
      purpose: { kind: "mention" },
    })
    expect(result).toMatchObject({ status: "completed" })

    const rows = await discloseRows(workspace)
    const triggerAndParent = [channel, thread].sort()
    const withToolResult = [channel, thread, elsewhere].sort()
    expect({
      loop: rows.filter((row) => row.operation === "ai.agent-loop").map((row) => row.streams),
      digest: rows.filter((row) => row.operation === "ai.turn-digest").map((row) => row.streams),
    }).toEqual({
      loop: [triggerAndParent, withToolResult],
      digest: [withToolResult],
    })
  })
})
