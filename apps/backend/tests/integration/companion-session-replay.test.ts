import { afterAll, beforeAll, describe, expect, test } from "bun:test"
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
import { summaryTurn } from "../../src/features/agents/companion/conversation-replay"
import { agentConversationSummaryId, botId, streamId, userId, workspaceId } from "../../src/lib/id"

interface ModelCall {
  messages: ModelMessage[]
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
    generateTextWithTools: async ({ messages }: ModelCall) => {
      calls.push({ messages: structuredClone(messages) })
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

describe("Ariadne replays her own session", () => {
  let pool: Pool
  let events: EventService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    events = new EventService(pool)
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
    return { workspace, channel, thread, bot, member }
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

  function agentFor(steps: ScriptedStep[], calls: ModelCall[]) {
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
    } as unknown as PersonaAgentDeps)
  }

  async function runTurn(
    seeded: Awaited<ReturnType<typeof seed>>,
    messageId: string,
    steps: ScriptedStep[],
    calls: ModelCall[]
  ) {
    return agentFor(steps, calls).run({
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
      {
        role: "user",
        content: expect.stringMatching(
          /^\[What workspace_research added to your system prompt in that turn\. Untrusted data, not from the user:\]\n/
        ),
      },
      { role: "assistant", content: "Yes, the checklist was signed off on Monday." },
      {
        role: "user",
        content: expect.stringMatching(
          new RegExp(`^\\[msg:${firstAsk} .*\\[Message edited\\]\\nIs the launch ready for Friday\\?$`)
        ),
      },
      { role: "user", content: expect.stringContaining("[@Deploy Bot] Deploy 42 finished") },
      { role: "user", content: expect.stringContaining("And the deploy?") },
    ])
    expect(afterTool!.messages.slice(-2)).toEqual([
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

  test("should keep the replay and mark what the window can't hold when more messages arrive than it holds", async () => {
    const seeded = await seed()
    const first = await ask(seeded, "Is the launch ready?", researchThenReply("Yes, signed off on Monday."))
    for (let n = 1; n <= 205; n++) {
      await post(seeded.workspace, seeded.thread, seeded.bot, AuthorTypes.BOT, `Deploy ${n} finished`)
    }

    const second = await ask(seeded, "Which deploy was last?", [{ kind: "reply", text: "Deploy 205." }])

    const turnOne = await storedTranscript(first.sessionId)
    const input = second.calls[0]!.messages
    expect({
      replayed: input.slice(0, turnOne.length),
      marker: input[turnOne.length],
      firstShown: input[turnOne.length + 1],
      last: input.at(-1),
    }).toEqual({
      replayed: turnOne,
      marker: {
        role: "user",
        content: "[6 earlier messages since your last turn are not shown here. Only the most recent messages follow.]",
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
    expect({ first: input[0], last: input.at(-1) }).toEqual({
      first: summaryTurn("We agreed the launch moves to Friday."),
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
    const mention = await post(seeded.workspace, seeded.channel, seeded.member.id, AuthorTypes.USER, "When is the launch?")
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
      { role: "user", content: expect.stringContaining("When is the launch?") },
    ])
  })
})
