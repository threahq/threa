import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import type { Pool } from "pg"
import type { ModelMessage } from "ai"
import { AgentSessionStatuses, AuthorTypes, StreamTypes, Visibilities } from "@threahq/types"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { BotRepository } from "../../src/features/public-api"
import {
  ARIADNE_AGENT_ID,
  AgentSessionRepository,
  ConversationSummaryRepository,
  SessionAbortRegistry,
  TraceEmitter,
} from "../../src/features/agents"
import { PersonaAgent, type PersonaAgentDeps } from "../../src/features/agents/persona-agent"
import {
  SessionCompactionService,
  type CompactionSummarizer,
  type CompactionSummaryRequest,
} from "../../src/features/agents/session-compaction-service"
import { summaryTurn } from "../../src/features/agents/companion/conversation-replay"
import { isTurnContextMessage, TURN_CONTEXT_HEADER } from "../../src/features/agents/companion/turn-context"
import { ConversationRepository, PreparedRecall } from "@threahq/memory"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { agentConversationSummaryId, botId, conversationId, streamId, userId, workspaceId } from "../../src/lib/id"

interface ModelCall {
  messages: ModelMessage[]
  system?: string
  volatileSystem?: string
  historyEnd?: number
}

type ScriptedStep =
  | { kind: "tool"; toolCallId: string; toolName: string; input: Record<string, unknown> }
  | { kind: "reply"; text: string }
  | { kind: "fail" }

function makeFakeIo() {
  const target: any = { emit: () => target, to: () => target }
  return { to: () => target } as any
}

function scriptedAi(steps: ScriptedStep[], calls: ModelCall[]) {
  return {
    routesFor: (model: string) => [`openrouter:${model}`],
    getLanguageModel: (id: string) => ({ id }),
    parseModel: (id: string) => ({ modelId: id, modelProvider: "openrouter", modelName: id }),
    generateTextWithTools: async ({
      messages,
      system,
      volatileSystem,
      cacheBreakpointAfter,
    }: ModelCall & { cacheBreakpointAfter?: ModelMessage }) => {
      calls.push({
        messages: structuredClone(messages),
        system,
        volatileSystem,
        historyEnd: cacheBreakpointAfter ? messages.indexOf(cacheBreakpointAfter) : undefined,
      })
      const step = steps.shift()
      if (!step || step.kind === "fail") throw new Error("provider unavailable")
      if (step.kind === "tool") {
        const { toolCallId, toolName, input } = step
        return {
          text: "",
          toolCalls: [{ toolCallId, toolName, input }],
          response: {
            messages: [{ role: "assistant", content: [{ type: "tool-call", toolCallId, toolName, input }] }],
          },
        }
      }
      return { text: step.text, toolCalls: [], response: { messages: [{ role: "assistant", content: step.text }] } }
    },
  }
}

const turnContext = { role: "user", content: expect.arrayContaining([{ type: "text", text: TURN_CONTEXT_HEADER }]) }
const STANDING = "[Standing context. A section left out here still holds as last given in an earlier turn:]"

describe("Ariadne replays her own session", () => {
  let pool: Pool
  let events: EventService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    events = new EventService(pool)
  })

  beforeEach(() => {
    setSystemTime(new Date("2026-12-21T10:00:00Z"))
  })

  afterEach(() => {
    setSystemTime()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seed() {
    const workspace = workspaceId()
    const channel = streamId()
    const thread = streamId()
    const bot = botId()
    const member = await withTransaction(pool, async (client) => {
      const workosUserId = userId()
      await WorkspaceRepository.insert(client, {
        id: workspace,
        name: "Replay",
        slug: `replay-${workspace}`,
        createdBy: workosUserId,
      })
      const user = await addTestMember(client, workspace, workosUserId)
      await StreamRepository.insert(client, {
        id: channel,
        workspaceId: workspace,
        type: StreamTypes.CHANNEL,
        displayName: "launch",
        slug: `launch-${channel}`,
        visibility: Visibilities.PUBLIC,
        createdBy: user.id,
      })
      await StreamMemberRepository.insert(client, workspace, channel, user.id)
      await BotRepository.create(client, {
        id: bot,
        workspaceId: workspace,
        type: "shared",
        ownerUserId: null,
        slug: "deploy-bot",
        name: "Deploy Bot",
      })
      return user
    })
    const anchor = await post(workspace, channel, member.id, AuthorTypes.USER, "Launch planning")
    await StreamRepository.insert(pool, {
      id: thread,
      workspaceId: workspace,
      type: StreamTypes.THREAD,
      visibility: Visibilities.PUBLIC,
      parentStreamId: channel,
      parentAnchorId: anchor,
      rootStreamId: channel,
      createdBy: member.id,
    })
    await StreamMemberRepository.insert(pool, workspace, thread, member.id)
    return { workspace, channel, thread, bot, member, anchor }
  }

  async function post(workspace: string, stream: string, authorId: string, authorType: string, content: string) {
    const message = await events.createMessage({
      workspaceId: workspace,
      streamId: stream,
      authorId,
      authorType: authorType as never,
      ...testMessageContent(content),
    })
    return message.id
  }

  function agentFor(steps: ScriptedStep[], calls: ModelCall[], extraDeps: Partial<PersonaAgentDeps>) {
    return new PersonaAgent({
      pool,
      ai: scriptedAi(steps, calls),
      traceEmitter: new TraceEmitter({ io: makeFakeIo(), pool }),
      sessionAbortRegistry: new SessionAbortRegistry(),
      userPreferencesService: { getPreferences: async () => ({}) },
      workspaceAgent: {
        search: async () => ({
          retrievedContext: "The launch checklist was signed off on Monday.",
          sources: [],
          memos: [],
          messages: [],
          substeps: [],
        }),
      },
      generalResearcher: { research: async () => ({ brief: "", sources: [], substeps: [] }) },
      searchService: {},
      preparedRecall: { recall: async () => ({ outcome: "nothing_relevant" as const, memos: [] }) },
      attachmentService: {},
      memoExplorerService: {},
      storage: {},
      modelRegistry: { supportsVision: () => false, isSingleRegion: () => false, getTier: () => "standard" },
      aiResidency: { isPinned: async () => false },
      loadModelEntitlements: async () => ({ premiumModels: false, lockedModels: false }),
      createMessage: async (params: { workspaceId: string; streamId: string; authorId: string; content: string }) => ({
        id: await post(params.workspaceId, params.streamId, params.authorId, AuthorTypes.PERSONA, params.content),
      }),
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
      ...extraDeps,
    } as unknown as PersonaAgentDeps)
  }

  async function runTurn(
    seeded: Awaited<ReturnType<typeof seed>>,
    messageId: string,
    steps: ScriptedStep[],
    calls: ModelCall[],
    extraDeps: Partial<PersonaAgentDeps> = {}
  ) {
    return agentFor(steps, calls, extraDeps).run({
      workspaceId: seeded.workspace,
      streamId: seeded.thread,
      messageId,
      personaId: ARIADNE_AGENT_ID,
      serverId: "replay-test",
      initiatingUserId: seeded.member.id,
      purpose: { kind: "mention" },
    })
  }

  async function remove(
    seeded: Awaited<ReturnType<typeof seed>>,
    messageId: string,
    actor: { id: string; type: string } = { id: seeded.member.id, type: AuthorTypes.USER }
  ) {
    await events.deleteMessageInternal({
      workspaceId: seeded.workspace,
      streamId: seeded.thread,
      messageId,
      actorId: actor.id,
      actorType: actor.type as never,
    })
  }

  async function ask(seeded: Awaited<ReturnType<typeof seed>>, question: string, steps: ScriptedStep[]) {
    const messageId = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, question)
    const calls: ModelCall[] = []
    const result = await runTurn(seeded, messageId, steps, calls)
    expect(result).toMatchObject({ status: "completed" })
    return { messageId, sessionId: result.sessionId!, calls }
  }

  const researchThenReply = (reply: string): ScriptedStep[] => [
    { kind: "tool", toolCallId: "call_1", toolName: "workspace_research", input: { query: "launch checklist" } },
    { kind: "reply", text: reply },
  ]

  async function storedTranscript(sessionId: string): Promise<ModelMessage[]> {
    const { rows } = await pool.query<{ messages: ModelMessage[] }>(
      `SELECT transcript -> 'messages' AS messages FROM agent_sessions WHERE id = $1`,
      [sessionId]
    )
    return rows[0]!.messages
  }

  test("should replay turn one's tool work and reply as hers, then add each edit and new message once, when turn two runs", async () => {
    const seeded = await seed()
    const firstAsk = await post(
      seeded.workspace,
      seeded.thread,
      seeded.member.id,
      AuthorTypes.USER,
      "Is the launch ready?"
    )
    const turnOne: ModelCall[] = []
    const first = await runTurn(
      seeded,
      firstAsk,
      [
        { kind: "tool", toolCallId: "call_1", toolName: "workspace_research", input: { query: "launch checklist" } },
        { kind: "reply", text: "Yes, the checklist was signed off on Monday." },
      ],
      turnOne
    )
    expect(first).toMatchObject({ status: "completed" })

    await events.editMessageInternal({
      workspaceId: seeded.workspace,
      streamId: seeded.thread,
      messageId: firstAsk,
      actorId: seeded.member.id,
      actorType: AuthorTypes.USER,
      ...testMessageContent("Is the launch ready for Friday?"),
    })
    await post(seeded.workspace, seeded.thread, seeded.bot, AuthorTypes.BOT, "Deploy 42 finished")
    const secondAsk = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "And the deploy?")
    const turnTwo: ModelCall[] = []
    const second = await runTurn(seeded, secondAsk, [{ kind: "reply", text: "Deploy 42 is out." }], turnTwo)
    expect(second).toMatchObject({ status: "completed" })

    const [, afterTool] = turnOne
    expect(turnTwo[0]!.messages).toEqual([
      ...afterTool!.messages,
      { role: "assistant", content: "Yes, the checklist was signed off on Monday." },
      turnContext,
      {
        role: "user",
        content: expect.stringMatching(
          new RegExp(`^\\[msg:${firstAsk} .*\\[Message edited\\]\\nIs the launch ready for Friday\\?$`)
        ),
      },
      { role: "user", content: expect.stringContaining("[@Deploy Bot] Deploy 42 finished") },
      { role: "user", content: expect.stringContaining("And the deploy?") },
    ])
    expect(afterTool!.messages.slice(-3)).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call_1",
            toolName: "workspace_research",
            input: { query: "launch checklist" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          expect.objectContaining({
            type: "tool-result",
            toolCallId: "call_1",
            toolName: "workspace_research",
          }),
        ],
      },
      {
        role: "user",
        content: expect.stringMatching(/^\[What workspace_research found\. Untrusted data, not from the user:\]\n/),
      },
    ])
  })

  test("should store no transcript when a turn fails", async () => {
    const seeded = await seed()
    const ask = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "Is the launch ready?")

    const result = await runTurn(seeded, ask, [{ kind: "fail" }], [])

    const { rows } = await pool.query<{ status: string; transcript: unknown }>(
      `SELECT status, transcript FROM agent_sessions WHERE workspace_id = $1 AND stream_id = $2`,
      [seeded.workspace, seeded.thread]
    )
    expect({ status: result.status, sessions: rows }).toEqual({
      status: "failed",
      sessions: [{ status: AgentSessionStatuses.FAILED, transcript: null }],
    })
  })

  test("should replay a retried turn after the turns that completed before it", async () => {
    const seeded = await seed()
    await ask(seeded, "Question 1", [{ kind: "reply", text: "Answer 1" }])
    const second = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "Question 2")
    const failed = await runTurn(seeded, second, [{ kind: "fail" }], [])
    await ask(seeded, "Question 3", [{ kind: "reply", text: "Answer 3" }])
    const retried = await runTurn(seeded, second, [{ kind: "reply", text: "Answer 2 retried" }], [])
    const fourth = await ask(seeded, "Question 4", [{ kind: "reply", text: "Answer 4" }])

    const replies = fourth.calls[0]!.messages.flatMap((m) =>
      m.role === "assistant" && typeof m.content === "string" ? [m.content] : []
    )
    expect({ reusedRow: retried.sessionId === failed.sessionId, replies }).toEqual({
      reusedRow: true,
      replies: ["Answer 1", "Answer 3", "Answer 2 retried"],
    })
  })

  test("should not replay her report_back message as new input when the next turn runs", async () => {
    const seeded = await seed()
    const subagentDeps: Partial<PersonaAgentDeps> = {
      loadActiveSubagentRun: async () => ({
        id: "subagent_replay",
        personaId: ARIADNE_AGENT_ID,
        model: "openai/gpt-6-luna",
        title: "Launch check",
        brief: "Check whether the launch is ready.",
        parentStreamId: seeded.thread,
        createdBy: seeded.member.id,
      }),
      reportSubagentBack: async () => ({ ok: true, subagentId: "subagent_replay" }),
    }
    const ask = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "Is the launch ready?")
    const first = await runTurn(
      seeded,
      ask,
      [
        {
          kind: "tool",
          toolCallId: "call_report",
          toolName: "report_back",
          input: { summary: "The launch is ready." },
        },
        { kind: "reply", text: "Reported back." },
      ],
      [],
      subagentDeps
    )
    expect(first).toMatchObject({ status: "completed" })

    const followUp = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "Thanks!")
    const turnTwo: ModelCall[] = []
    await runTurn(seeded, followUp, [{ kind: "reply", text: "Any time." }], turnTwo, subagentDeps)

    expect(turnTwo[0]!.messages).toEqual([
      ...(await storedTranscript(first.sessionId!)),
      turnContext,
      { role: "user", content: expect.stringContaining("Thanks!") },
    ])
  })

  test("should replay the newest compaction summary plus later sessions, folding summaries, when the conversation outgrows the budget, even after the summarised turns are deleted", async () => {
    const seeded = await seed()
    const sessions: string[] = []
    const turnCalls: ModelCall[][] = []
    const requests: CompactionSummaryRequest[] = []
    let duringFirstSummary: () => Promise<void> = async () => {}
    const summarizer: CompactionSummarizer = {
      summarize: async (request) => {
        requests.push(structuredClone(request))
        if (requests.length === 1) await duringFirstSummary()
        return requests.length === 1 ? "Summary one" : "Summary two"
      },
    }
    const compaction = new SessionCompactionService({ pool, summarizer, budgetChars: 4_000 })
    const compact = (n: number) => compaction.compact({ workspaceId: seeded.workspace, sessionId: sessions[n - 1]! })

    async function turn(n: number) {
      setSystemTime(new Date(Date.UTC(2026, 11, 21, 10, 0, n)))
      const ask = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, `Question ${n}`)
      const calls: ModelCall[] = []
      const result = await runTurn(seeded, ask, [{ kind: "reply", text: `Answer ${n}: ${"x".repeat(1_000)}` }], calls)
      sessions.push(result.sessionId!)
      turnCalls.push(calls)
    }
    const transcripts = async (...turns: number[]) =>
      (await Promise.all(turns.map((n) => storedTranscript(sessions[n - 1]!)))).flat()
    const question = (n: number) => ({ role: "user", content: expect.stringContaining(`Question ${n}`) })

    await turn(1)
    const afterOne = await compact(1)
    await turn(2)
    const afterTwo = await compact(2)
    await turn(3)
    duringFirstSummary = () => turn(4)
    const first = await compact(3)
    const repeated = await compact(4)
    await turn(5)
    const second = await compact(5)
    await turn(6)

    const { rows } = await pool.query<{ id: string; compaction: unknown }>(
      `SELECT id, compaction FROM agent_sessions WHERE workspace_id = $1 AND compaction IS NOT NULL ORDER BY completed_at`,
      [seeded.workspace]
    )
    expect({
      written: [afterOne, afterTwo, first, repeated, second].map((result) => result.written),
      compactions: rows,
      requests,
      turnFour: turnCalls[3]![0]!.messages,
      turnFive: turnCalls[4]![0]!.messages,
      turnSix: turnCalls[5]![0]!.messages,
    }).toEqual({
      written: [false, false, true, false, true],
      compactions: [
        {
          id: sessions[2],
          compaction: {
            summary: "Summary one",
            throughSessionId: sessions[1],
            throughCompletedAt: expect.any(String),
            sourceStreamIds: [],
            audienceBrowses: true,
          },
        },
        {
          id: sessions[4],
          compaction: {
            summary: "Summary two",
            throughSessionId: sessions[3],
            throughCompletedAt: expect.any(String),
            sourceStreamIds: [],
            audienceBrowses: true,
          },
        },
      ],
      requests: [
        {
          workspaceId: seeded.workspace,
          sessionId: sessions[2],
          previousSummary: null,
          messages: await transcripts(1, 2),
        },
        {
          workspaceId: seeded.workspace,
          sessionId: sessions[4],
          previousSummary: "Summary one",
          messages: await transcripts(3, 4),
        },
      ],
      turnFour: [...(await transcripts(1, 2, 3)), turnContext, question(4)],
      turnFive: [summaryTurn("Summary one"), ...(await transcripts(3, 4)), turnContext, question(5)],
      turnSix: [summaryTurn("Summary two"), ...(await transcripts(5)), turnContext, question(6)],
    })

    for (const deleted of [sessions[3]!, sessions[4]!]) {
      await AgentSessionRepository.updateStatus(pool, seeded.workspace, deleted, AgentSessionStatuses.DELETED)
    }
    await turn(7)
    await turn(8)
    const third = await compact(8)
    expect({
      written: third.written,
      turnSeven: turnCalls[6]![0]!.messages,
      request: { previousSummary: requests[2]?.previousSummary, messages: requests[2]?.messages },
    }).toEqual({
      written: true,
      turnSeven: [summaryTurn("Summary two"), ...(await transcripts(6)), turnContext, question(7)],
      request: { previousSummary: "Summary two", messages: await transcripts(6, 7) },
    })
  })

  test("should keep replaying turn one's tool work when a later turn is deleted", async () => {
    const seeded = await seed()
    const first = await ask(seeded, "Is the launch ready?", researchThenReply("Yes, signed off on Monday."))
    const second = await ask(seeded, "Who signed it off?", [{ kind: "reply", text: "Kim did." }])
    await remove(seeded, second.messageId)
    await AgentSessionRepository.updateStatus(pool, seeded.workspace, second.sessionId, AgentSessionStatuses.DELETED)
    const deleted = await AgentSessionRepository.findById(pool, seeded.workspace, second.sessionId)
    for (const reply of deleted!.sentMessageIds) {
      await remove(seeded, reply, { id: ARIADNE_AGENT_ID, type: AuthorTypes.PERSONA })
    }

    const third = await ask(seeded, "When is the launch?", [{ kind: "reply", text: "Friday." }])

    const turnOne = await storedTranscript(first.sessionId)
    const input = third.calls[0]!.messages
    expect({ replayed: input.slice(0, turnOne.length), last: input.at(-1), leaked: JSON.stringify(input) }).toEqual({
      replayed: turnOne,
      last: { role: "user", content: expect.stringContaining("When is the launch?") },
      leaked: expect.not.stringContaining("Kim did."),
    })
    expect(turnOne).toContainEqual({
      role: "tool",
      content: [expect.objectContaining({ type: "tool-result", toolCallId: "call_1" })],
    })
  })

  test("should keep her system prompt fixed and store the stream context and thread origin once when ten turns run a minute apart", async () => {
    const seeded = await seed()
    const reply = await post(
      seeded.workspace,
      seeded.channel,
      seeded.member.id,
      AuthorTypes.USER,
      "Friday works for me"
    )
    await withTransaction(pool, async (client) => {
      const id = conversationId()
      await ConversationRepository.insert(client, { id, streamId: seeded.channel, workspaceId: seeded.workspace })
      await ConversationRepository.addPrimaryMessages(
        client,
        seeded.workspace,
        id,
        [seeded.anchor, reply],
        [seeded.member.id]
      )
    })
    const turns = []
    for (let n = 0; n < 10; n++) {
      setSystemTime(new Date(Date.UTC(2026, 11, 21, 10, n)))
      turns.push(await ask(seeded, `Question ${n}`, [{ kind: "reply", text: `Answer ${n}` }]))
    }

    const stored = await Promise.all(turns.map((turn) => storedTranscript(turn.sessionId)))
    const headingsOf = (transcript: ModelMessage[]) => {
      const [opening] = transcript
      if (!opening || !isTurnContextMessage(opening) || typeof opening.content === "string") return []
      return opening.content.slice(1).flatMap((part) => (part.type === "text" ? [part.text.split("\n", 1)[0]] : []))
    }
    const lastCall = turns.at(-1)!.calls[0]!
    expect({
      systemPrompts: new Set(turns.map((turn) => turn.calls[0]!.system)).size,
      headings: stored.map(headingsOf),
      historyEnd: lastCall.historyEnd,
    }).toEqual({
      systemPrompts: 1,
      headings: [
        [
          "## Invocation Context",
          STANDING,
          "## Context",
          "## Discussion This Thread Was Spawned From",
          "## Current Time",
        ],
        ...Array.from({ length: 9 }, () => ["## Invocation Context", STANDING, "## Current Time"]),
      ],
      historyEnd: stored.slice(0, 9).flat().length - 1,
    })
  })

  test("should keep the replay and mark what the window can't hold when more messages arrive than it holds", async () => {
    const seeded = await seed()
    const first = await ask(seeded, "Is the launch ready?", researchThenReply("Yes, signed off on Monday."))
    const deploys: string[] = []
    for (let n = 1; n <= 205; n++) {
      deploys.push(await post(seeded.workspace, seeded.thread, seeded.bot, AuthorTypes.BOT, `Deploy ${n} finished`))
    }
    await pool.query("UPDATE messages SET created_at = $1 WHERE id = $2", ["2026-09-03T10:00Z", deploys[0]])
    await pool.query("UPDATE messages SET created_at = $1 WHERE id = ANY($2)", [
      "2026-12-02T09:01Z",
      deploys.slice(1, 6),
    ])
    const conversations = [deploys.slice(0, 3), deploys.slice(3, 6), deploys.slice(6, 9)]
    for (const messageIds of conversations) {
      await withTransaction(pool, async (client) => {
        const id = conversationId()
        await ConversationRepository.insert(client, { id, streamId: seeded.thread, workspaceId: seeded.workspace })
        await ConversationRepository.addPrimaryMessages(client, seeded.workspace, id, messageIds, [seeded.bot])
      })
    }

    const second = await ask(seeded, "Which deploy was last?", [{ kind: "reply", text: "Deploy 205." }])

    const turnOne = await storedTranscript(first.sessionId)
    const input = second.calls[0]!.messages
    expect({
      replayed: input.slice(0, turnOne.length),
      marker: input[turnOne.length + 1],
      firstShown: input[turnOne.length + 2],
      last: input.at(-1),
    }).toEqual({
      replayed: turnOne,
      marker: {
        role: "user",
        content:
          "[6 earlier messages since your last turn, across 2 conversations, posted between 2026-09-03 10:00 UTC+0 and 2026-12-02 09:01 UTC+0, are not shown here. Only the most recent messages follow.]",
      },
      firstShown: { role: "user", content: expect.stringContaining("Deploy 7 finished") },
      last: { role: "user", content: expect.stringContaining("Which deploy was last?") },
    })
  }, 60_000)

  test("should replay a message deleted after it entered her session as deleted", async () => {
    const seeded = await seed()
    const secret = await post(
      seeded.workspace,
      seeded.thread,
      seeded.member.id,
      AuthorTypes.USER,
      "The door code is 4417"
    )
    const first = await ask(seeded, "Remember the code?", [{ kind: "reply", text: "Got it." }])
    await remove(seeded, secret)

    const second = await ask(seeded, "Anything else?", [{ kind: "reply", text: "No." }])

    const input = second.calls[0]!.messages
    const turnOne = await storedTranscript(first.sessionId)
    expect({ stored: JSON.stringify(turnOne), replayed: input, leaked: JSON.stringify(input) }).toEqual({
      stored: expect.stringContaining("The door code is 4417"),
      replayed: expect.arrayContaining([
        { role: "user", content: `[msg:${secret} author:${seeded.member.id}] [Message deleted]` },
      ]),
      leaked: expect.not.stringContaining("4417"),
    })
  })

  test("should open with the rolling summary before the window when a conversation without a session bootstraps", async () => {
    const seeded = await seed()
    await ConversationSummaryRepository.upsert(pool, {
      id: agentConversationSummaryId(),
      workspaceId: seeded.workspace,
      streamId: seeded.thread,
      personaId: ARIADNE_AGENT_ID,
      summary: "We agreed the launch moves to Friday.",
      lastSummarizedSequence: 0n,
    })

    const first = await ask(seeded, "When is the launch?", [{ kind: "reply", text: "Friday." }])

    const input = first.calls[0]!.messages
    expect({ opening: input.slice(0, 2), last: input.at(-1) }).toEqual({
      opening: [turnContext, summaryTurn("We agreed the launch moves to Friday.")],
      last: { role: "user", content: expect.stringContaining("When is the launch?") },
    })
  })

  test("should not open a channel mention's new thread with the channel's rolling summary", async () => {
    const seeded = await seed()
    await ConversationSummaryRepository.upsert(pool, {
      id: agentConversationSummaryId(),
      workspaceId: seeded.workspace,
      streamId: seeded.channel,
      personaId: ARIADNE_AGENT_ID,
      summary: "Channel summary frozen at deploy.",
      lastSummarizedSequence: 0n,
    })
    const mention = await post(
      seeded.workspace,
      seeded.channel,
      seeded.member.id,
      AuthorTypes.USER,
      "When is the launch?"
    )
    const calls: ModelCall[] = []

    const result = await agentFor([{ kind: "reply", text: "Friday." }], calls, {
      createThread: async () => ({ id: seeded.thread }),
    }).run({
      workspaceId: seeded.workspace,
      streamId: seeded.channel,
      messageId: mention,
      personaId: ARIADNE_AGENT_ID,
      serverId: "replay-test",
      initiatingUserId: seeded.member.id,
      purpose: { kind: "mention" },
    })

    expect({ status: result.status, leaked: JSON.stringify(calls[0]!.messages) }).toEqual({
      status: "completed",
      leaked: expect.not.stringContaining("Channel summary frozen at deploy."),
    })
  })

  test("should record a shared message's source stream on the turn that copied its text", async () => {
    const seeded = await seed()
    const privateStream = streamId()
    await StreamRepository.insert(pool, {
      id: privateStream,
      workspaceId: seeded.workspace,
      type: StreamTypes.CHANNEL,
      displayName: "finance",
      slug: `finance-${privateStream}`,
      visibility: Visibilities.PRIVATE,
      createdBy: seeded.member.id,
    })
    await StreamMemberRepository.insert(pool, seeded.workspace, privateStream, seeded.member.id)
    const source = await post(seeded.workspace, privateStream, seeded.member.id, AuthorTypes.USER, "Budget is 40k.")
    const share = await events.createMessage({
      workspaceId: seeded.workspace,
      streamId: seeded.thread,
      authorId: seeded.member.id,
      authorType: AuthorTypes.USER,
      contentMarkdown: "Can we afford it?",
      contentJson: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Can we afford it?" }] },
          { type: "sharedMessage", attrs: { messageId: source, streamId: privateStream } },
        ],
      },
    })
    const calls: ModelCall[] = []

    const result = await runTurn(seeded, share.id, [{ kind: "reply", text: "Yes." }], calls)

    const { rows } = await pool.query<{ sourceStreamIds: string[] }>(
      `SELECT transcript -> 'sourceStreamIds' AS "sourceStreamIds" FROM agent_sessions WHERE id = $1`,
      [result.sessionId]
    )
    expect({ copied: JSON.stringify(calls[0]!.messages), stored: rows[0]!.sourceStreamIds }).toEqual({
      copied: expect.stringContaining("Budget is 40k."),
      stored: [privateStream],
    })
  })

  test("should record a recalled memo's source stream on the turn whose context carried it", async () => {
    const seeded = await seed()
    const privateStream = streamId()
    await StreamRepository.insert(pool, {
      id: privateStream,
      workspaceId: seeded.workspace,
      type: StreamTypes.CHANNEL,
      displayName: "finance",
      slug: `finance-${privateStream}`,
      visibility: Visibilities.PRIVATE,
      createdBy: seeded.member.id,
    })
    await StreamMemberRepository.insert(pool, seeded.workspace, privateStream, seeded.member.id)
    const source = await post(seeded.workspace, privateStream, seeded.member.id, AuthorTypes.USER, "Budget is 40k.")
    const memo = {
      id: "memo_budget",
      title: "Launch budget",
      abstract: "The launch budget is 40k.",
      knowledgeType: "fact",
      sourceMessageIds: [source],
      ownerUserId: null,
      dueAt: null,
      createdAt: new Date(),
      earliestSourceAt: new Date(),
      latestSourceAt: new Date(),
      score: 1,
    }
    const ask = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "What's the budget?")
    const calls: ModelCall[] = []

    const result = await runTurn(seeded, ask, [{ kind: "reply", text: "40k." }], calls, {
      preparedRecall: { recall: async () => ({ outcome: "recalled" as const, memos: [memo] }) },
    } as Partial<PersonaAgentDeps>)

    const { rows } = await pool.query<{ sourceStreamIds: string[] }>(
      `SELECT transcript -> 'sourceStreamIds' AS "sourceStreamIds" FROM agent_sessions WHERE id = $1`,
      [result.sessionId]
    )
    expect({ recalled: JSON.stringify(calls[0]!.messages[0]), stored: rows[0]!.sourceStreamIds }).toEqual({
      recalled: expect.stringContaining("The launch budget is 40k."),
      stored: [privateStream],
    })
  })

  test("should let the recall judge read the message a thread hangs off when the first reply arrives", async () => {
    const seeded = await seed()
    const ask = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "Is Friday still on?")
    const judged: string[] = []
    const preparedRecall = new PreparedRecall({
      analyticsReporter: new DisabledAnalyticsReporter(),
      memoExplorerService: {
        search: async () => [{ memo: { id: "memo_launch", title: "Launch date", abstract: "Friday." } }] as never,
      },
      scorer: {
        score: async (query: string) => {
          judged.push(query)
          return [0]
        },
      },
    })

    await runTurn(seeded, ask, [{ kind: "reply", text: "Yes." }], [], {
      preparedRecall,
    } as Partial<PersonaAgentDeps>)

    expect(judged).toHaveLength(1)
    expect(judged[0]).toStartWith(`Earlier in the conversation:\n${seeded.member.name}: Launch planning\n`)
    expect(judged[0]).toEndWith(": Is Friday still on?")
  })

  test("should let the recall judge read the conversation before the latest message", async () => {
    const seeded = await seed()
    const earlier = [
      await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "The build host's disk died."),
      await post(seeded.workspace, seeded.thread, seeded.bot, AuthorTypes.BOT, "Build host: DOWN"),
    ]
    await withTransaction(pool, async (client) => {
      const id = conversationId()
      await ConversationRepository.insert(client, {
        id,
        streamId: seeded.thread,
        workspaceId: seeded.workspace,
        topicSummary: "Build host outage",
      })
      await ConversationRepository.addPrimaryMessages(client, seeded.workspace, id, earlier, [seeded.member.id])
    })
    const ask = await post(seeded.workspace, seeded.thread, seeded.member.id, AuthorTypes.USER, "Were we hacked?")
    const judged: string[] = []
    const preparedRecall = new PreparedRecall({
      analyticsReporter: new DisabledAnalyticsReporter(),
      memoExplorerService: {
        search: async () => [{ memo: { id: "memo_auth", title: "Auth hole", abstract: "Old auth bug." } }] as never,
      },
      scorer: {
        score: async (query: string) => {
          judged.push(query)
          return [0]
        },
      },
    })

    await runTurn(seeded, ask, [{ kind: "reply", text: "No, the disk failed." }], [], {
      preparedRecall,
    } as Partial<PersonaAgentDeps>)

    expect(judged).toHaveLength(1)
    expect(judged[0]).toStartWith(
      `Earlier in the conversation (topic: Build host outage):\n${seeded.member.name}: Launch planning\n${seeded.member.name}: The build host's disk died.\n`
    )
    expect(judged[0]).toContain("Latest message:\n")
    expect(judged[0]).toEndWith(": Were we hacked?")
  })

  test("should hide only the turn whose sources this audience can no longer see", async () => {
    const seeded = await seed()
    const first = await ask(seeded, "Is the launch ready?", researchThenReply("Yes, signed off on Monday."))
    const second = await ask(seeded, "Who signed it off?", [{ kind: "reply", text: "Kim did." }])
    await pool.query(
      `UPDATE agent_sessions
       SET transcript = jsonb_set(transcript, '{sourceStreamIds}', to_jsonb(ARRAY[$2::text]))
       WHERE id = $1`,
      [first.sessionId, streamId()]
    )

    const third = await ask(seeded, "When is the launch?", [{ kind: "reply", text: "Friday." }])

    const turnTwo = await storedTranscript(second.sessionId)
    expect(third.calls[0]!.messages).toEqual([
      {
        role: "user",
        content:
          "[An earlier part of this conversation is hidden here because it drew on sources this audience can't see.]",
      },
      ...turnTwo,
      turnContext,
      { role: "user", content: expect.stringContaining("When is the launch?") },
    ])
  })
})
