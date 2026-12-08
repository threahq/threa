import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import * as memosModule from "@threahq/memory"
import { AgentToolNames, AuthorTypes, StreamTypes } from "@threahq/types"
import * as dbModule from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { HttpError } from "../../lib/errors"
import { logger } from "../../lib/logger"
import { MessageRepository, MessageVersionRepository } from "../messaging"
import {
  StreamPoliciesRepository,
  StreamRepository,
  StreamEventRepository,
  onboardingStreamUniquenessKey,
} from "../streams"
import { SearchRepository } from "../search"
import { PersonaAgent, type PersonaAgentDeps, type PersonaAgentInput } from "./persona-agent"
import { DraftsRepository, type Draft } from "../drafts"
import { PersonaRepository, type Persona } from "./persona-repository"
import { AgentSessionRepository, SessionStatuses, type AgentSession } from "./session-repository"
import type { SubagentRun } from "../subagents"
import { SessionAbortRegistry } from "./session-abort-registry"
import { TraceEmitter } from "./trace-emitter"
import { ONBOARDING_GREETING_OPENER } from "./companion/prompt/turn-purpose-prompt"
import { GENERAL_RESEARCH_TOOL_POLICY } from "./general-researcher"
import type { WorkspaceIntegrationService } from "../workspace-integrations"

const SONNET = "openrouter:anthropic/claude-sonnet-4.6"
const OPUS = "openrouter:anthropic/claude-opus-4.8"

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_1"
const PERSONA_ID = "persona_1"
const TRIGGER_MESSAGE_ID = "msg_trigger_1"
const SUPERSEDED_SESSION_ID = "agsess_prev"
const RUNNING_SESSION_ID = "agsess_new"

const persona: Persona = {
  id: PERSONA_ID,
  workspaceId: null,
  slug: "ariadne",
  name: "Ariadne",
  description: null,
  avatarEmoji: null,
  avatarUrl: null,
  systemPrompt: "You are a test persona.",
  model: SONNET,
  escalationModel: OPUS,
  temperature: 0,
  maxTokens: null,
  enabledTools: [],
  tonePreset: null,
  brevityPreset: null,
  tonePrompt: null,
  brevityPrompt: null,
  managedBy: "system",
  ownerUserId: null,
  status: "active",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
}

const PARENT_STREAM_ID = "stream_parent"
const stream = {
  id: STREAM_ID,
  workspaceId: WORKSPACE_ID,
  type: StreamTypes.SCRATCHPAD,
  rootStreamId: null,
  parentStreamId: null,
  displayName: "Test pad",
  createdBy: "usr_1",
} as any

function makeDraft(overrides?: Partial<Draft>): Draft {
  return {
    id: "draft_1",
    workspaceId: WORKSPACE_ID,
    userId: "usr_owner",
    scope: `aside:${STREAM_ID}:draft_1`,
    rootStreamId: null,
    contentJson: null,
    contentMarkdown: "body",
    attachmentIds: [],
    command: null,
    contextRefs: null,
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
    version: 1,
    lastClientWriteId: null,
    supersededWriteIds: null,
    clientUpdatedAt: new Date("2026-08-24T07:05:00Z"),
    stashedAt: null,
    createdAt: new Date("2026-08-24T07:00:00Z"),
    updatedAt: new Date("2026-08-24T07:05:00Z"),
    deletedAt: null,
    ...overrides,
  } as Draft
}

function makeSession(overrides?: Partial<AgentSession>): AgentSession {
  return {
    id: RUNNING_SESSION_ID,
    workspaceId: WORKSPACE_ID,
    streamId: STREAM_ID,
    personaId: PERSONA_ID,
    triggerMessageId: TRIGGER_MESSAGE_ID,
    triggerMessageRevision: 1,
    supersedesSessionId: null,
    status: SessionStatuses.RUNNING,
    currentStep: 0,
    currentStepType: null,
    serverId: "server_1",
    callbackTokenHash: null,
    replyKeyGeneration: null,
    heartbeatAt: null,
    abortRequestedAt: null,
    responseMessageId: null,
    error: null,
    lastSeenSequence: null,
    sentMessageIds: [],
    contextMessageIds: [],
    episodeSummary: null,
    responseValidationFailed: false,
    providerFailedModel: null,
    reflectiveCapturedAt: null,
    createdAt: new Date("2026-02-19T12:00:00Z"),
    completedAt: null,
    ...overrides,
  }
}

function makeTriggerMessage(authorId: string) {
  return {
    id: TRIGGER_MESSAGE_ID,
    streamId: STREAM_ID,
    sequence: 1n,
    authorId,
    authorType: AuthorTypes.USER,
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "What's new in the auth rollout?",
    replyCount: 0,
    clientMessageId: null,
    sentVia: null,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-02-19T11:58:00Z"),
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
  }
}

/** Every unstubbed repository read hits this and sees an empty database. */
const emptyDb = { query: async () => ({ rows: [], rowCount: 0 }) } as any

let audienceBrowsesSpy: ReturnType<typeof stubAudienceBrowses>

function stubAudienceBrowses() {
  return spyOn(memosModule, "audienceBrowses").mockResolvedValue(true)
}

beforeEach(() => {
  audienceBrowsesSpy = stubAudienceBrowses()
})

function makeFakeIo() {
  const target: any = { emit: () => target, to: () => target }
  return { to: () => target } as any
}

/**
 * Run PersonaAgent.run for a supersede rerun against a stubbed AI, capturing
 * which model the agent loop is invoked with (the "stubbed AI capture" the
 * roadmap 2.3 Done-when asks for).
 */
async function runSupersedeRerun(params: {
  supersededFailedValidation: boolean
  authorityError?: Error
  threadError?: Error
  streamOverride?: Record<string, unknown>
  personaOverride?: Partial<Persona>
  purpose?: PersonaAgentInput["purpose"]
  /** When set, the trigger message resolves to this user's message (so the turn has an invoking user). */
  triggerAuthorUserId?: string
  /** Tool calls the stubbed model issues on its first turn; the second turn answers in text. */
  firstTurnToolCalls?: Array<{ toolCallId: string; toolName: string; input: unknown }>
  subagentRun?: SubagentRun
  finalText?: string
  extraDeps?: Partial<PersonaAgentDeps>
  /** The model the resumed session's previous attempt failed on with a provider error. */
  providerFailedModel?: string
}) {
  const supersededSession = makeSession({
    id: SUPERSEDED_SESSION_ID,
    status: SessionStatuses.SUPERSEDED,
    responseValidationFailed: params.supersededFailedValidation,
    completedAt: new Date("2026-02-19T11:59:00Z"),
  })
  const runningSession = makeSession({
    supersedesSessionId: SUPERSEDED_SESSION_ID,
    providerFailedModel: params.providerFailedModel ?? null,
  })

  spyOn(dbModule, "withClient").mockImplementation(async (_pool, callback: any) => callback(emptyDb))
  spyOn(dbModule, "withTransaction").mockImplementation(async (_pool, callback: any) => callback(emptyDb))

  const findPersona = spyOn(PersonaRepository, "findById").mockResolvedValue({ ...persona, ...params.personaOverride })
  if (params.triggerAuthorUserId) {
    spyOn(MessageRepository, "findById").mockResolvedValue(
      makeTriggerMessage(params.triggerAuthorUserId) as unknown as never
    )
  }
  // A thread's context walks parent ids up to its root (context-builder); the
  // parent must resolve to a different, rootless stream or that walk never ends.
  spyOn(StreamRepository, "findById").mockImplementation(async (_db, _workspaceId: string, id: string) =>
    id === PARENT_STREAM_ID ? { ...stream, id: PARENT_STREAM_ID } : { ...stream, ...params.streamOverride }
  )
  spyOn(StreamPoliciesRepository, "getToolPolicy").mockResolvedValue(null)
  const getCurrentRevision = spyOn(MessageVersionRepository, "getCurrentRevision").mockResolvedValue(1)
  spyOn(StreamEventRepository, "insert").mockImplementation(
    async (_db, input: any) =>
      ({ ...input, sequence: 1n, createdAt: new Date(), actorId: input.actorId ?? null }) as any
  )
  spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as any)

  spyOn(AgentSessionRepository, "findByTriggerMessage").mockResolvedValue(null)
  spyOn(AgentSessionRepository, "insertRunningOrSkip").mockResolvedValue(runningSession)
  spyOn(AgentSessionRepository, "findById").mockImplementation(async (_db, _workspaceId: string, id: string) =>
    id === SUPERSEDED_SESSION_ID ? supersededSession : runningSession
  )
  spyOn(AgentSessionRepository, "updateContextMessageIds").mockResolvedValue(undefined as any)
  spyOn(AgentSessionRepository, "completeSession").mockResolvedValue(
    makeSession({ status: SessionStatuses.COMPLETED, completedAt: new Date() })
  )
  const upsertStep = spyOn(AgentSessionRepository, "upsertStep").mockImplementation(
    async (_db, _workspaceId: string, input: any) =>
      ({
        id: input.id,
        sessionId: input.sessionId,
        stepNumber: input.stepNumber,
        stepType: input.stepType,
        content: input.content ?? null,
        contentCiphertext: null,
        contentEnvelope: null,
        sources: null,
        messageId: null,
        tokensUsed: null,
        startedAt: input.startedAt,
        completedAt: null,
      }) as any
  )
  spyOn(AgentSessionRepository, "updateCurrentStepType").mockResolvedValue(undefined as any)
  spyOn(AgentSessionRepository, "updateStep").mockResolvedValue(null as any)
  const markResponseValidationFailed = spyOn(AgentSessionRepository, "markResponseValidationFailed").mockResolvedValue(
    undefined as any
  )
  const updateStatus = spyOn(AgentSessionRepository, "updateStatus").mockResolvedValue(
    makeSession({
      status: SessionStatuses.FAILED,
      error: (params.authorityError ?? params.threadError)?.message ?? null,
    })
  )
  spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([])

  const researchInputs: Array<{ modelId?: string; tools?: Array<{ name: string }> }> = []
  const capturedModelStrings: string[] = []
  const capturedVolatilePrompts: string[] = []
  const capturedStablePrompts: string[] = []
  const capturedMessages: Array<Array<{ role: string; content: unknown }>> = []
  const capturedToolNames: string[][] = []
  const preferenceUserIds: string[] = []
  const ai = {
    canRunModel: () => true,
    getLanguageModel: (id: string) => ({ id }),
    parseModel: (id: string) => ({ modelId: id, modelProvider: "openrouter", modelName: id }),
    generateTextWithTools: async (opts: {
      modelString?: string
      system?: string
      volatileSystem?: string
      messages?: Array<{ role: string; content: unknown }>
      tools?: Record<string, unknown>
    }) => {
      const turn = capturedModelStrings.length
      capturedModelStrings.push(opts.modelString ?? "unknown")
      capturedToolNames.push(Object.keys(opts.tools ?? {}))
      capturedVolatilePrompts.push(opts.volatileSystem ?? "")
      capturedStablePrompts.push(opts.system ?? "")
      capturedMessages.push(opts.messages ?? [])
      if (turn === 0 && params.firstTurnToolCalls) {
        return { text: "", toolCalls: params.firstTurnToolCalls, response: { messages: [] } }
      }
      const text = params.finalText ?? "Revised final answer."
      return {
        text,
        toolCalls: [],
        response: { messages: [{ role: "assistant", content: text }] },
      }
    },
    // Supersede response validator: accept the revision so the turn commits.
    generateObject: async () => ({ value: { verdict: "accept", reason: "directly answers the edit" } }),
  } as any

  const research = mock(async (input: { modelId?: string; tools?: Array<{ name: string }> }) => {
    researchInputs.push(input)
    return { brief: "Research brief.", sources: [], substeps: [] }
  })

  const createMessage = mock(async () => ({ id: "msg_new_1" }))
  const createThread = mock(async () => {
    if (params.threadError) throw params.threadError
    return { id: "thread_1" }
  })

  const assertInitiatorWritable = mock(async () => {
    if (params.authorityError) throw params.authorityError
    return {} as never
  })
  const deps = {
    pool: emptyDb,
    assertInitiatorWritable,
    ai,
    traceEmitter: new TraceEmitter({ io: makeFakeIo(), pool: emptyDb }),
    sessionAbortRegistry: new SessionAbortRegistry(),
    userPreferencesService: {
      getPreferences: async (_workspaceId: string, userId: string) => {
        preferenceUserIds.push(userId)
        return {}
      },
    },
    workspaceAgent: { search: async () => ({}) },
    generalResearcher: { research: research as unknown as () => Promise<unknown> },
    searchService: {},
    conversationSummaryService: { updateForContext: async () => null },
    preparedRecall: { recall: async () => ({ outcome: "nothing_relevant" as const, memos: [] }) },
    attachmentService: {},
    memoExplorerService: {},
    storage: {},
    modelRegistry: { supportsVision: () => false, isSingleRegion: () => false },
    aiResidency: { isPinned: async () => false },
    createMessage,
    editMessage: async () => null,
    deleteMessage: async () => null,
    addReaction: async () => ({ id: "reaction_1" }),
    removeReaction: async () => null,
    createThread,
    scheduleFollowUp: async () => ({}),
    listFollowUps: async () => [],
    cancelFollowUp: async () => ({}),
    updateFollowUp: async () => ({}),
    loadActiveSubagentRun: async () => params.subagentRun ?? null,
    ...params.extraDeps,
  } as unknown as PersonaAgentDeps

  const agent = new PersonaAgent(deps)
  const result = await agent.run({
    workspaceId: WORKSPACE_ID,
    streamId: STREAM_ID,
    messageId: TRIGGER_MESSAGE_ID,
    personaId: PERSONA_ID,
    serverId: "server_1",
    initiatingUserId: "usr_1",
    purpose:
      params.purpose ??
      ({
        kind: "supersede_rerun",
        supersedesSessionId: SUPERSEDED_SESSION_ID,
        rerunContext: { cause: "invoking_message_edited", editedMessageId: TRIGGER_MESSAGE_ID },
      } as const),
  })

  const escalationSteps = upsertStep.mock.calls.filter(([, , input]: any[]) => input.stepType === "model_escalated")
  const digestContents = upsertStep.mock.calls
    .filter(([, , input]: any[]) => input.stepType === "turn_digest")
    .map(([, , input]: any[]) => JSON.parse(input.content))
  return {
    digestContents,
    result,
    researchInputs,
    capturedModelStrings,
    capturedVolatilePrompts,
    capturedStablePrompts,
    capturedMessages,
    capturedToolNames,
    preferenceUserIds,
    escalationSteps,
    markResponseValidationFailed,
    createMessage,
    createThread,
    updateStatus,
    assertInitiatorWritable,
    getCurrentRevision,
    findPersona,
  }
}

describe("PersonaAgent aside drafts in context", () => {
  afterEach(() => {
    mock.restore()
  })

  it("reads the aside's own drafts into the volatile prompt", async () => {
    const listByScopePrefix = spyOn(DraftsRepository, "listByScopePrefix").mockResolvedValue([
      makeDraft({ contentMarkdown: "Half a thought about the rollout window" }),
    ])

    const { capturedVolatilePrompts, capturedStablePrompts } = await runSupersedeRerun({
      supersededFailedValidation: false,
      streamOverride: { type: StreamTypes.ASIDE, createdBy: "usr_owner" },
    })

    expect(listByScopePrefix.mock.calls[0]?.[1]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      userId: "usr_owner",
      scopePrefix: `aside:${STREAM_ID}:`,
    })
    expect(capturedVolatilePrompts[0]).toContain("## Drafts open in this aside")
    expect(capturedVolatilePrompts[0]).toContain("Half a thought about the rollout window")
    // Never the cached half: the body changes as the user types, and a change
    // inside the prefix invalidates the cache for every turn that follows.
    expect(capturedStablePrompts[0]).not.toContain("Drafts open in this aside")
    expect(capturedStablePrompts[0]).not.toContain("Half a thought about the rollout window")
  })

  it("leaves every other stream type's prompt alone", async () => {
    const listByScopePrefix = spyOn(DraftsRepository, "listByScopePrefix").mockResolvedValue([])

    const { capturedVolatilePrompts } = await runSupersedeRerun({ supersededFailedValidation: false })

    expect(listByScopePrefix).not.toHaveBeenCalled()
    expect(capturedVolatilePrompts[0]).not.toContain("Drafts open in this aside")
  })
})

describe("PersonaAgent subagent kickoff", () => {
  afterEach(() => {
    mock.restore()
  })

  it("opens the model history with the hand-off brief when the thread is empty", async () => {
    // The kickoff thread has no messages, and the provider refuses an empty
    // history outright (AI_InvalidPromptError in the first live run) — the
    // brief must arrive as the opening user message, not only as prompt copy.
    const run: SubagentRun = {
      id: "subagent_run_1",
      workspaceId: WORKSPACE_ID,
      parentStreamId: PARENT_STREAM_ID,
      scopeStreamId: PARENT_STREAM_ID,
      parentSessionId: null,
      triggerMessageId: null,
      cardEventId: "event_card_1",
      threadStreamId: STREAM_ID,
      personaId: PERSONA_ID,
      model: OPUS,
      createdBy: "usr_1",
      title: "Plan the identification search",
      brief: "Find the TV host who alighted at Nacka strand this morning.",
      status: "active",
      statusNote: null,
      resultMessageId: null,
      createdAt: new Date("2026-09-01T00:00:00Z"),
      updatedAt: new Date("2026-09-01T00:00:00Z"),
      statusChangedAt: new Date("2026-09-01T00:00:00Z"),
    }

    const { result, capturedMessages, capturedModelStrings } = await runSupersedeRerun({
      supersededFailedValidation: false,
      subagentRun: run,
      streamOverride: { type: StreamTypes.THREAD, rootStreamId: PARENT_STREAM_ID, parentStreamId: PARENT_STREAM_ID },
      purpose: { kind: "subagent_kickoff", subagentRunId: run.id },
    })

    expect(result.status).toBe("completed")
    expect(capturedModelStrings).toEqual([OPUS])
    const first = capturedMessages[0]?.[0]
    expect(first?.role).toBe("user")
    expect(String(first?.content)).toContain("Plan the identification search")
    expect(String(first?.content)).toContain("Find the TV host who alighted at Nacka strand this morning.")
  })

  it("should open an empty onboarding greeting turn with the opener and read the invoking user's preferences", async () => {
    const { result, capturedMessages, capturedVolatilePrompts, preferenceUserIds } = await runSupersedeRerun({
      supersededFailedValidation: false,
      purpose: { kind: "onboarding_greeting" },
    })

    expect(result.status).toBe("completed")
    expect(capturedMessages[0]).toEqual([{ role: "user", content: ONBOARDING_GREETING_OPENER }])
    expect(capturedVolatilePrompts[0]).toContain("## First meeting")
    expect(preferenceUserIds).toEqual(["usr_1"])
  })

  it("should skip an onboarding greeting when the stream already has a message", async () => {
    const { result, capturedModelStrings } = await runSupersedeRerun({
      supersededFailedValidation: false,
      streamOverride: { messageCount: 1 },
      purpose: { kind: "onboarding_greeting" },
    })

    expect(result).toMatchObject({ status: "skipped", skipReason: "onboarding stream already has messages" })
    expect(capturedModelStrings).toEqual([])
  })

  it("should carry the tour into a catch-up turn in the user's Meet Ariadne scratchpad", async () => {
    spyOn(StreamRepository, "findByUniquenessKey").mockImplementation(async (_db, _ws, key: string) =>
      key === onboardingStreamUniquenessKey("usr_1") ? stream : null
    )
    const { result, capturedVolatilePrompts } = await runSupersedeRerun({
      supersededFailedValidation: false,
      purpose: { kind: "catch_up" },
    })

    expect(result.status).toBe("completed")
    expect(capturedVolatilePrompts[0]).toContain("give a short tour")
  })

  it("should carry the tour into a follow-up that degrades to a catch-up", async () => {
    spyOn(StreamRepository, "findByUniquenessKey").mockImplementation(async (_db, _ws, key: string) =>
      key === onboardingStreamUniquenessKey("usr_1") ? stream : null
    )
    const { capturedVolatilePrompts } = await runSupersedeRerun({
      supersededFailedValidation: false,
      purpose: { kind: "follow_up", followUpId: "followup_gone" },
    })

    expect(capturedVolatilePrompts[0]).toContain("give a short tour")
  })

  it("should run a plain catch-up in a scratchpad other than the user's Meet Ariadne one", async () => {
    spyOn(StreamRepository, "findByUniquenessKey").mockImplementation(async (_db, _ws, key: string) =>
      key === onboardingStreamUniquenessKey("usr_1") ? { ...stream, id: "stream_meet_ariadne" } : null
    )
    const { capturedVolatilePrompts } = await runSupersedeRerun({
      supersededFailedValidation: false,
      purpose: { kind: "catch_up" },
    })

    expect(capturedVolatilePrompts[0]).not.toContain("## First meeting")
  })

  it("should drop the tour once the Meet Ariadne conversation is past its opening", async () => {
    spyOn(StreamRepository, "findByUniquenessKey").mockImplementation(async (_db, _ws, key: string) =>
      key === onboardingStreamUniquenessKey("usr_1") ? stream : null
    )
    const { capturedVolatilePrompts } = await runSupersedeRerun({
      supersededFailedValidation: false,
      streamOverride: { messageCount: 4 },
      purpose: { kind: "catch_up" },
    })

    expect(capturedVolatilePrompts[0]).not.toContain("## First meeting")
  })

  it("skips a kickoff whose run is no longer active instead of calling the provider on an empty thread", async () => {
    const { result, capturedModelStrings } = await runSupersedeRerun({
      supersededFailedValidation: false,
      subagentRun: undefined,
      streamOverride: { type: StreamTypes.THREAD, rootStreamId: PARENT_STREAM_ID, parentStreamId: PARENT_STREAM_ID },
      purpose: { kind: "subagent_kickoff", subagentRunId: "subagent_run_gone" },
    })

    expect(result).toMatchObject({ status: "skipped", skipReason: "subagent_run_not_active" })
    expect(capturedModelStrings).toEqual([])
  })

  it("leaves another persona in the thread on its own model, without the run's report_back", async () => {
    const run: SubagentRun = {
      id: "subagent_run_1",
      workspaceId: WORKSPACE_ID,
      parentStreamId: PARENT_STREAM_ID,
      scopeStreamId: PARENT_STREAM_ID,
      parentSessionId: null,
      triggerMessageId: null,
      cardEventId: "event_card_1",
      threadStreamId: STREAM_ID,
      personaId: "persona_someone_else",
      model: OPUS,
      createdBy: "usr_1",
      title: "Plan the identification search",
      brief: "Find the TV host.",
      status: "active",
      statusNote: null,
      resultMessageId: null,
      createdAt: new Date("2026-09-01T00:00:00Z"),
      updatedAt: new Date("2026-09-01T00:00:00Z"),
      statusChangedAt: new Date("2026-09-01T00:00:00Z"),
    }

    const { result, capturedModelStrings, capturedToolNames } = await runSupersedeRerun({
      supersededFailedValidation: false,
      subagentRun: run,
      streamOverride: { type: StreamTypes.THREAD, rootStreamId: PARENT_STREAM_ID, parentStreamId: PARENT_STREAM_ID },
    })

    expect(result.status).toBe("completed")
    expect(capturedModelStrings).toEqual([SONNET])
    expect(capturedToolNames[0]).not.toContain("report_back")
  })
})

describe("PersonaAgent per-turn model resolution (roadmap 2.3)", () => {
  afterEach(() => {
    mock.restore()
  })

  it("runs the escalation model when the superseded attempt failed response validation", async () => {
    const {
      result,
      capturedModelStrings,
      escalationSteps,
      markResponseValidationFailed,
      getCurrentRevision,
      findPersona,
    } = await runSupersedeRerun({
      supersededFailedValidation: true,
    })

    expect(result.status).toBe("completed")
    expect(findPersona).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, PERSONA_ID)
    expect(getCurrentRevision).toHaveBeenCalledWith(emptyDb, WORKSPACE_ID, TRIGGER_MESSAGE_ID)
    expect(result.messagesSent).toBe(1)
    expect(capturedModelStrings).toEqual([OPUS])
    // The escalation is visible in the trace with its provenance.
    expect(escalationSteps).toHaveLength(1)
    expect(JSON.parse((escalationSteps[0][2] as { content: string }).content)).toEqual({
      fromModel: SONNET,
      toModel: OPUS,
      cause: "previous_attempt_failed_validation",
      personaId: PERSONA_ID,
    })
    // This turn produced a valid revision, so it must not carry the marker forward.
    expect(markResponseValidationFailed).not.toHaveBeenCalled()
  })

  it("should run the fallback model when the session's previous attempt failed on the chosen model's provider", async () => {
    const { result, capturedModelStrings, escalationSteps } = await runSupersedeRerun({
      supersededFailedValidation: false,
      providerFailedModel: SONNET,
    })

    expect(result.status).toBe("completed")
    expect(capturedModelStrings).toEqual(["openrouter:anthropic/claude-haiku-5.5"])
    expect(escalationSteps.map((call) => JSON.parse((call[2] as { content: string }).content))).toEqual([
      {
        fromModel: SONNET,
        toModel: "openrouter:anthropic/claude-haiku-5.5",
        cause: "provider_failed",
        personaId: PERSONA_ID,
      },
    ])
  })

  it("runs the persona model when the superseded attempt passed validation", async () => {
    const { result, capturedModelStrings, escalationSteps } = await runSupersedeRerun({
      supersededFailedValidation: false,
    })

    expect(result.status).toBe("completed")
    expect(capturedModelStrings).toEqual([SONNET])
    expect(escalationSteps).toHaveLength(0)
  })

  it("runs the general researcher on the model this turn resolved, not the researcher's own default", async () => {
    const { result, researchInputs, capturedModelStrings } = await runSupersedeRerun({
      // The escalated turn is the interesting one: the sub-agent must follow the
      // model the turn actually ran on, not the persona's base model either.
      supersededFailedValidation: true,
      personaOverride: { enabledTools: [AgentToolNames.GENERAL_RESEARCH] },
      triggerAuthorUserId: "usr_1",
      firstTurnToolCalls: [
        {
          toolCallId: "call_1",
          toolName: AgentToolNames.GENERAL_RESEARCH,
          input: { query: "What changed in the auth rollout?" },
        },
      ],
    })

    expect(result.status).toBe("completed")
    expect(capturedModelStrings[0]).toBe(OPUS)
    expect(researchInputs).toHaveLength(1)
    // Same model the turn ran on — not GENERAL_RESEARCH_MODEL_ID, the no-turn fallback.
    expect(researchInputs[0]?.modelId).toBe(OPUS)
  })

  it("repairs exact message references through the production runtime sink", async () => {
    const referencedId = "msg_01JABCDEFGHJKMNPQRSTVWXYZ0"
    spyOn(SearchRepository, "getAccessibleStreamsForAgent").mockResolvedValue([STREAM_ID])
    const lookup = spyOn(MessageRepository, "findByIdsInStreams").mockImplementation(
      async (_db, workspaceId, ids, streamIds) =>
        workspaceId === WORKSPACE_ID && ids.includes(referencedId) && streamIds.includes(STREAM_ID)
          ? new Map([[referencedId, { id: referencedId, streamId: STREAM_ID } as never]])
          : new Map()
    )

    const { result, createMessage } = await runSupersedeRerun({
      supersededFailedValidation: false,
      triggerAuthorUserId: "usr_1",
      finalText: `See ${referencedId}`,
    })

    expect(result.status).toBe("completed")
    expect(createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: `See [${referencedId}](shared-message:${STREAM_ID}/${referencedId})` })
    )
    expect(lookup.mock.calls).toContainEqual([expect.anything(), WORKSPACE_ID, [referencedId], [STREAM_ID]])
  })

  it("terminalizes a denied channel-mention thread creation on the parent stream", async () => {
    const denial = new HttpError("read only", {
      status: 403,
      code: "STREAM_READ_ONLY",
      details: { reason: "archived" },
    })
    const { result, capturedModelStrings, createMessage, createThread, updateStatus } = await runSupersedeRerun({
      supersededFailedValidation: false,
      threadError: denial,
      streamOverride: { type: StreamTypes.CHANNEL },
      purpose: { kind: "mention" },
    })

    expect(createThread).toHaveBeenCalledTimes(1)
    expect(updateStatus).toHaveBeenCalledTimes(1)
    expect(updateStatus).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      RUNNING_SESSION_ID,
      SessionStatuses.FAILED,
      {
        error: "HttpError: read only",
        providerFailedModel: null,
      }
    )
    expect(result).toMatchObject({ status: "failed", retryable: false, messagesSent: 0, sentMessageIds: [] })
    expect(capturedModelStrings).toEqual([])
    expect(createMessage).not.toHaveBeenCalled()
  })

  it("rechecks the initiating user immediately before provider execution and terminalizes denial", async () => {
    const denial = new HttpError("read only", {
      status: 403,
      code: "STREAM_READ_ONLY",
      details: { reason: "archived" },
    })
    const { result, capturedModelStrings, createMessage, assertInitiatorWritable } = await runSupersedeRerun({
      supersededFailedValidation: false,
      authorityError: denial,
    })

    expect(assertInitiatorWritable).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      principal: { kind: "user", userId: "usr_1" },
    })
    expect(result).toMatchObject({ status: "failed", retryable: false, messagesSent: 0, sentMessageIds: [] })
    expect(capturedModelStrings).toEqual([])
    expect(createMessage).not.toHaveBeenCalled()
  })
})

describe("PersonaAgent memo browse flag", () => {
  afterEach(() => {
    mock.restore()
  })

  const room: memosModule.MemoAudience = { kind: "room", roomStreamId: STREAM_ID }
  const measurements = [
    { name: "browse only now", atStart: false, atWrite: true, stored: true },
    { name: "browse only at turn start", atStart: true, atWrite: false, stored: true },
    { name: "never browse", atStart: false, atWrite: false, stored: false },
  ]

  for (const { name, atStart, atWrite, stored } of measurements) {
    it(`should store the turn digest's browse flag as ${stored} when the audience's reach is: ${name}`, async () => {
      audienceBrowsesSpy.mockReset()
      audienceBrowsesSpy.mockResolvedValueOnce(atStart).mockResolvedValue(atWrite)

      const { digestContents } = await runSupersedeRerun({
        supersededFailedValidation: false,
        personaOverride: { enabledTools: [AgentToolNames.LIST_FOLLOW_UPS] },
        firstTurnToolCalls: [{ toolCallId: "call_1", toolName: AgentToolNames.LIST_FOLLOW_UPS, input: {} }],
        finalText: "Nothing pending.",
      })

      expect({
        digestContents,
        measured: audienceBrowsesSpy.mock.calls.map(([, , workspaceId, audience]) => ({ workspaceId, audience })),
      }).toEqual({
        digestContents: [
          {
            findings: "Nothing pending.",
            toolsCalled: ["list_follow_ups"],
            sources: [],
            sourceStreamIds: [],
            audienceBrowses: stored,
          },
        ],
        measured: atStart
          ? [{ workspaceId: WORKSPACE_ID, audience: room }]
          : [
              { workspaceId: WORKSPACE_ID, audience: room },
              { workspaceId: WORKSPACE_ID, audience: room },
            ],
      })
    })

    it(`should pass save_memo requiresBrowse ${stored} when the audience's reach is: ${name}`, async () => {
      audienceBrowsesSpy.mockReset()
      audienceBrowsesSpy.mockResolvedValueOnce(atStart).mockResolvedValue(atWrite)
      const saveMemo = mock(async () => ({
        ok: true as const,
        memoId: "memo_1",
        title: "Deploy day",
        deduped: false,
        scope: "workspace" as const,
      }))

      await runSupersedeRerun({
        supersededFailedValidation: false,
        personaOverride: { enabledTools: [AgentToolNames.SAVE_MEMO] },
        firstTurnToolCalls: [
          {
            toolCallId: "call_1",
            toolName: AgentToolNames.SAVE_MEMO,
            input: {
              title: "Deploy day",
              abstract: "We deploy on Fridays.",
              knowledgeType: "decision",
              sourceMessageIds: [TRIGGER_MESSAGE_ID],
            },
          },
        ],
        extraDeps: { saveMemo: saveMemo as unknown as PersonaAgentDeps["saveMemo"] },
      })

      const [saved] = saveMemo.mock.calls.map(([params]: any[]) => ({
        requiresBrowse: params.requiresBrowse,
        audience: params.audience,
      }))
      expect(saved).toEqual({ requiresBrowse: stored, audience: null })
    })
  }
})

describe("PersonaAgent integration tools", () => {
  afterEach(() => {
    mock.restore()
  })

  const isIntegrationTool = (name: string) => name.startsWith("github_") || name.startsWith("linear_")
  const workspaceIntegrationService = {} as WorkspaceIntegrationService
  const generalResearchCall = [
    { toolCallId: "call_1", toolName: AgentToolNames.GENERAL_RESEARCH, input: { query: "Open incidents?" } },
  ]

  const integrationToolsOf = async (params: { browses: boolean; enabledTools: string[] | null }) => {
    audienceBrowsesSpy.mockResolvedValue(params.browses)
    const warn = spyOn(logger, "warn").mockImplementation(() => logger)
    const { capturedToolNames, researchInputs } = await runSupersedeRerun({
      supersededFailedValidation: false,
      personaOverride: { enabledTools: params.enabledTools as Persona["enabledTools"] },
      triggerAuthorUserId: "usr_1",
      firstTurnToolCalls: generalResearchCall,
      extraDeps: { workspaceIntegrationService },
    })
    return {
      main: capturedToolNames[0]?.filter(isIntegrationTool),
      researcher: researchInputs[0]?.tools?.map((tool) => tool.name).filter(isIntegrationTool),
      depsWarnings: warn.mock.calls.filter(([, message]) => /GitHub deps|Linear deps/.test(String(message))),
    }
  }

  it("should give the main tool set and the researcher GitHub and Linear when the audience browses the workspace", async () => {
    expect(
      await integrationToolsOf({
        browses: true,
        enabledTools: [AgentToolNames.GENERAL_RESEARCH, AgentToolNames.GITHUB_REPOS, AgentToolNames.LINEAR_GET_ISSUE],
      })
    ).toEqual({
      main: [AgentToolNames.GITHUB_REPOS, AgentToolNames.LINEAR_GET_ISSUE],
      researcher: GENERAL_RESEARCH_TOOL_POLICY.filter(isIntegrationTool),
      depsWarnings: [],
    })
  })

  it("should give neither GitHub nor Linear, and warn about neither, when the audience can't browse the workspace", async () => {
    expect(
      await integrationToolsOf({
        browses: false,
        enabledTools: [AgentToolNames.GENERAL_RESEARCH, AgentToolNames.GITHUB_REPOS, AgentToolNames.LINEAR_GET_ISSUE],
      })
    ).toEqual({ main: [], researcher: [], depsWarnings: [] })
  })

  it("should give neither to a persona with every tool enabled when the audience can't browse the workspace", async () => {
    expect(await integrationToolsOf({ browses: false, enabledTools: null })).toEqual({
      main: [],
      researcher: [],
      depsWarnings: [],
    })
  })
})
