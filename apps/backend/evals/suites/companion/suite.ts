import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import type { EvalSuite, EvalContext } from "../../framework/types"
import { companionCases, type CompanionInput, type CompanionExpected, type CompanionHistoryMessage } from "./cases"
import type { CompanionOutput, CompanionTrajectoryStep, CompanionTurn } from "./types"
import {
  shouldRespondEvaluator,
  contentContainsEvaluator,
  contentContainsAnyEvaluator,
  contentNotContainsEvaluator,
  brevityEvaluator,
  minWordsEvaluator,
  asksQuestionEvaluator,
  webSearchUsageEvaluator,
  webSearchQueryEvaluator,
  guideUsageEvaluator,
  wholePageReadEvaluator,
  lookupBeforeAnswerEvaluator,
  sessionAnswerEvaluator,
  ownClaimsEvaluator,
  createResponseQualityEvaluator,
  createToneEvaluator,
  createLanguageEvaluator,
  accuracyEvaluator,
  responseDecisionAccuracyEvaluator,
  averageQualityEvaluator,
} from "./evaluators"
import {
  ARIADNE_AGENT_ID,
  COMPANION_MODEL_ID,
  COMPANION_TEMPERATURE,
  PersonaAgent,
  type PersonaAgentInput,
  type PersonaAgentDeps,
  type AgentSessionStep,
  WorkspaceAgent,
  PeopleResolver,
  GeneralResearcher,
  PersonaRepository,
  TraceEmitter,
  SessionAbortRegistry,
  AgentSessionRepository,
  ContextBagRepository,
  buildAgentMessageContent,
} from "../../../src/features/agents"
import { AttachmentService, createMalwareScanner } from "../../../src/features/attachments"
import { UserPreferencesService } from "../../../src/features/user-preferences"
import { createThreaMemoryHost, threaStreamGate } from "../../../src/features/memos"
import {
  ConversationRepository,
  EmbeddingService,
  DecisionsRelevanceScorer,
  MemoExplorerService,
  PreparedRecall,
  PREPARED_RECALL_QUESTION,
  MemoRepository,
  Reranker,
  SearchService,
  SearchQueryExpander,
  SearchRefiner,
} from "@threahq/memory"
import { StreamRepository, StreamMemberRepository } from "../../../src/features/streams"
import { UserRepository } from "../../../src/features/workspaces"
import { MessageRepository } from "../../../src/features/messaging"
import { createModelRegistry, DecisionsAvailability } from "@threahq/agent-runtime"
import { WorkspaceAIResidencyPolicy } from "../../../src/features/ai-usage"
import type { StorageProvider } from "../../../src/lib/storage/s3-client"
import { EventService } from "../../../src/features/messaging"
import type { Server } from "socket.io"
import type { Pool } from "pg"
import { parseMarkdown } from "@threahq/prosemirror"
import { BotRepository } from "../../../src/features/public-api"
import { AuthorTypes, type AuthorType, ContextIntents, ContextRefKinds, MemoTypes, StreamTypes } from "@threahq/types"
import { ulid } from "ulid"
import {
  botId as generateBotId,
  conversationId as generateConversationId,
  memoId as generateMemoId,
  streamId as generateStreamId,
  userId as generateUserId,
} from "../../../src/lib/id"
import { insertEvalPersona } from "../../framework/eval-persona"
import { loadGuideArticles } from "@threahq/user-guide"

function getModelConfig(ctx: EvalContext): { model: string; temperature: number } {
  const override = ctx.componentOverrides?.["companion"]
  return {
    model: override?.model ?? ctx.permutation.model,
    temperature: override?.temperature ?? ctx.permutation.temperature ?? COMPANION_TEMPERATURE,
  }
}

const STREAM_TYPE_TO_DB_STREAM_TYPE: Record<
  CompanionInput["streamType"],
  (typeof StreamTypes)[keyof typeof StreamTypes]
> = {
  scratchpad: StreamTypes.SCRATCHPAD,
  channel: StreamTypes.CHANNEL,
  thread: StreamTypes.THREAD,
  dm: StreamTypes.DM,
  system: StreamTypes.SYSTEM,
  aside: StreamTypes.ASIDE,
  doc: StreamTypes.DOC,
}

function mapStreamTypeToDbStreamType(
  streamType: CompanionInput["streamType"]
): (typeof StreamTypes)[keyof typeof StreamTypes] {
  return STREAM_TYPE_TO_DB_STREAM_TYPE[streamType]
}

async function setMessageCreatedAt(pool: Pool, messageId: string, createdAt: string): Promise<void> {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid eval message createdAt: ${createdAt}`)
  }
  await pool.query(`UPDATE messages SET created_at = $1 WHERE id = $2`, [date, messageId])
}

async function setupTestData(
  input: CompanionInput,
  ctx: EvalContext
): Promise<{
  personaId: string
  streamId: string
}> {
  const pool = ctx.pool
  const modelConfig = getModelConfig(ctx)

  const templatePersona = await PersonaRepository.findById(pool, ctx.workspaceId, ARIADNE_AGENT_ID)
  if (!templatePersona) {
    throw new Error(`Could not resolve built-in companion persona ${ARIADNE_AGENT_ID} (see built-in-agents.ts)`)
  }
  if (!templatePersona.systemPrompt) {
    throw new Error(`Built-in companion persona ${ARIADNE_AGENT_ID} has no system prompt`)
  }

  const testPersonaId = await insertEvalPersona(pool, {
    template: templatePersona,
    model: modelConfig.model,
    slugPrefix: "eval-ariadne",
    name: "Ariadne (Eval)",
  })

  const dbStreamType = mapStreamTypeToDbStreamType(input.streamType)

  let hostStreamId: string | undefined
  if (input.asideHost) {
    hostStreamId = generateStreamId()
    await StreamRepository.insert(pool, {
      id: hostStreamId,
      workspaceId: ctx.workspaceId,
      type: StreamTypes.CHANNEL,
      displayName: input.asideHost.name ?? "Eval aside host",
      slug: `eval-host-${ulid().toLowerCase().slice(0, 8)}`,
      visibility: "private",
      companionMode: "off",
      createdBy: ctx.userId,
    })
    await StreamMemberRepository.insert(pool, ctx.workspaceId, hostStreamId, ctx.userId)
  }

  const testStreamId = generateStreamId()
  await StreamRepository.insert(pool, {
    id: testStreamId,
    workspaceId: ctx.workspaceId,
    type: dbStreamType,
    displayName: input.streamContext?.name ?? `Eval ${input.streamType}`,
    slug: input.streamType === "channel" ? `eval-${ulid().toLowerCase().slice(0, 8)}` : undefined,
    description: input.streamContext?.description,
    visibility: "private",
    companionMode: input.trigger === "companion" ? "on" : "off",
    companionPersonaId: input.trigger === "companion" ? testPersonaId : undefined,
    parentStreamId: hostStreamId,
    createdBy: ctx.userId,
  })

  await StreamMemberRepository.insert(pool, ctx.workspaceId, testStreamId, ctx.userId)

  if (dbStreamType === StreamTypes.DM) {
    const counterpartId = generateUserId()
    const suffix = ulid().toLowerCase().slice(0, 8)
    await UserRepository.insert(pool, {
      id: counterpartId,
      workspaceId: ctx.workspaceId,
      workosUserId: `workos_eval_dm_${suffix}`,
      email: `eval-dm-${suffix}@test.local`,
      slug: `eval-dm-${suffix}`,
      name: "Eval Counterpart",
      role: "member",
    })
    await StreamMemberRepository.insert(pool, ctx.workspaceId, testStreamId, counterpartId)
  }

  const eventService = new EventService(pool)

  const userPreferencesService = new UserPreferencesService(pool)
  await userPreferencesService.updatePreferences(ctx.workspaceId, ctx.userId, { timezone: input.timezone ?? "UTC" })

  const otherAuthors = new Map<string, { id: string; type: AuthorType }>()
  const resolveAuthor = async (msg: CompanionHistoryMessage): Promise<{ id: string; type: AuthorType }> => {
    if (msg.role === "user") return { id: ctx.userId, type: AuthorTypes.USER }
    if (msg.role === "assistant") return { id: testPersonaId, type: AuthorTypes.PERSONA }
    const key = `${msg.role}:${msg.name}`
    const known = otherAuthors.get(key)
    if (known) return known
    const suffix = ulid().toLowerCase().slice(-8)
    const author =
      msg.role === "bot"
        ? {
            id: (
              await BotRepository.create(pool, {
                id: generateBotId(),
                workspaceId: ctx.workspaceId,
                type: "shared",
                ownerUserId: null,
                slug: `eval-bot-${suffix}`,
                name: msg.name,
              })
            ).id,
            type: AuthorTypes.BOT,
          }
        : {
            id: await insertEvalPersona(pool, {
              template: templatePersona,
              model: modelConfig.model,
              slugPrefix: "eval-other-persona",
              name: msg.name,
            }),
            type: AuthorTypes.PERSONA,
          }
    otherAuthors.set(key, author)
    return author
  }

  const seedConversationHistory = async (
    targetStreamId: string,
    history: CompanionHistoryMessage[],
    pinTimeIso?: string
  ): Promise<string[]> => {
    const pinMs = pinTimeIso ? new Date(pinTimeIso).getTime() : undefined
    if (pinTimeIso && pinMs !== undefined && Number.isNaN(pinMs)) {
      throw new Error(`Invalid eval pin time for seeded history: ${pinTimeIso}`)
    }
    const ids: string[] = []
    for (let i = 0; i < history.length; i++) {
      const msg = history[i]
      const author = await resolveAuthor(msg)
      const message = await eventService.createMessage({
        workspaceId: ctx.workspaceId,
        streamId: targetStreamId,
        authorId: author.id,
        authorType: author.type,
        contentJson: parseMarkdown(msg.content),
        contentMarkdown: msg.content,
      })
      const syntheticCreatedAt =
        msg.createdAt ?? (pinMs !== undefined ? new Date(pinMs - (history.length - i) * 1000).toISOString() : undefined)
      if (syntheticCreatedAt) {
        await setMessageCreatedAt(pool, message.id, syntheticCreatedAt)
      }
      ids.push(message.id)
    }
    return ids
  }

  if (input.conversationHistory && input.conversationHistory.length > 0) {
    await seedConversationHistory(testStreamId, input.conversationHistory, input.currentTime)
  }

  if (input.workspaceContext && input.workspaceContext.length > 0) {
    for (const contextStream of input.workspaceContext) {
      const contextStreamId = generateStreamId()
      await StreamRepository.insert(pool, {
        id: contextStreamId,
        workspaceId: ctx.workspaceId,
        type: mapStreamTypeToDbStreamType(contextStream.streamType ?? "scratchpad"),
        displayName: contextStream.name ?? `Eval Context ${ulid().toLowerCase().slice(0, 6)}`,
        slug: contextStream.streamType === "channel" ? `eval-context-${ulid().toLowerCase().slice(-8)}` : undefined,
        description: contextStream.description,
        visibility: "private",
        companionMode: "off",
        createdBy: ctx.userId,
      })

      await StreamMemberRepository.insert(pool, ctx.workspaceId, contextStreamId, ctx.userId)
      const seededIds = await seedConversationHistory(
        contextStreamId,
        contextStream.conversationHistory,
        input.currentTime
      )
      for (const conversation of contextStream.conversations ?? []) {
        const id = generateConversationId()
        await ConversationRepository.insert(pool, {
          id,
          streamId: contextStreamId,
          workspaceId: ctx.workspaceId,
          topicSummary: conversation.topic,
          summary: conversation.summary,
        })
        await ConversationRepository.addPrimaryMessages(
          pool,
          ctx.workspaceId,
          id,
          seededIds.slice(conversation.from, conversation.to + 1),
          [ctx.userId]
        )
      }
      if (contextStream.archived) {
        await StreamRepository.update(pool, ctx.workspaceId, contextStreamId, { archivedAt: new Date() })
      }

      if (contextStream.memos && contextStream.memos.length > 0) {
        const [firstMessage] = await MessageRepository.list(pool, ctx.workspaceId, contextStreamId, { limit: 1 })
        if (!firstMessage) throw new Error("workspaceContext memos need seeded conversationHistory to cite")
        const embeddings = await new EmbeddingService({ ai: ctx.ai }).embedBatch(
          contextStream.memos.map((memo) => memo.abstract),
          { workspaceId: ctx.workspaceId, functionId: "memo-embedding" }
        )
        for (const [index, memo] of contextStream.memos.entries()) {
          const id = generateMemoId()
          await MemoRepository.insert(pool, {
            id,
            workspaceId: ctx.workspaceId,
            memoType: MemoTypes.MESSAGE,
            sourceMessageId: firstMessage.id,
            title: memo.title,
            abstract: memo.abstract,
            sourceMessageIds: [firstMessage.id],
            participantIds: [ctx.userId],
            knowledgeType: memo.knowledgeType,
          })
          await MemoRepository.updateEmbedding(pool, ctx.workspaceId, id, embeddings[index])
        }
      }
    }
  }

  if (input.asideHost && hostStreamId) {
    await seedConversationHistory(hostStreamId, input.asideHost.conversationHistory, input.currentTime)
    const hostMessages = await MessageRepository.list(pool, ctx.workspaceId, hostStreamId, { limit: 100 })
    const visibleMessageIds = (input.asideHost.visibleIndices ?? hostMessages.map((_, i) => i)).map(
      (index, position) => {
        const message = hostMessages[index]
        if (!message) {
          throw new Error(
            `asideHost.visibleIndices[${position}] = ${index} is outside the seeded host history (${hostMessages.length} messages)`
          )
        }
        return message.id
      }
    )
    await ContextBagRepository.insert(pool, {
      workspaceId: ctx.workspaceId,
      streamId: testStreamId,
      intent: ContextIntents.ASIDE,
      refs: [
        {
          kind: ContextRefKinds.VIEWPORT,
          streamId: hostStreamId,
          visibleMessageIds,
          capturedAt: new Date().toISOString(),
        },
      ],
      createdBy: ctx.userId,
    })
  }

  return {
    personaId: testPersonaId,
    streamId: testStreamId,
  }
}

async function postUserTurn(ctx: EvalContext, streamId: string, content: string, createdAt?: string): Promise<string> {
  const message = await new EventService(ctx.pool).createMessage({
    workspaceId: ctx.workspaceId,
    streamId,
    authorId: ctx.userId,
    authorType: AuthorTypes.USER,
    contentJson: parseMarkdown(content),
    contentMarkdown: content,
  })
  if (createdAt) {
    await setMessageCreatedAt(ctx.pool, message.id, createdAt)
  }
  return message.id
}

function toTrajectoryStep(step: AgentSessionStep): CompanionTrajectoryStep {
  return {
    stepType: step.stepType,
    completed: step.completedAt !== null,
    sourceUrls: (step.sources ?? []).flatMap((source) => (typeof source.url === "string" ? [source.url] : [])),
    sourceMemoIds: (step.sources ?? []).flatMap((source) => (source.memoId ? [source.memoId] : [])),
    sourceStreamIds: (step.sources ?? []).flatMap((source) => (source.streamId ? [source.streamId] : [])),
    sourceMessageIds: (step.sources ?? []).flatMap((source) => (source.messageId ? [source.messageId] : [])),
    durationMs: step.completedAt ? step.completedAt.getTime() - step.startedAt.getTime() : null,
    ...(step.stepType === "tool_error" ||
    step.stepType === "tool_call" ||
    step.stepType === "workspace_search" ||
    step.stepType === "visit_page"
      ? { content: typeof step.content === "string" ? Array.from(step.content).slice(0, 4000).join("") : null }
      : {}),
  }
}

function readRecalledMemoIds(steps: Array<{ stepType: string; content: unknown }>): string[] {
  const step = steps.find((s) => s.stepType === "context_received")
  if (typeof step?.content !== "string") return []
  const { recalledMemos } = JSON.parse(step.content) as { recalledMemos?: Array<{ memoId?: string }> }
  return (recalledMemos ?? []).flatMap((memo) => (memo.memoId ? [memo.memoId] : []))
}

export async function runCompanionTask(
  input: CompanionInput,
  ctx: EvalContext,
  { requireWebSearch = true }: { requireWebSearch?: boolean } = {}
): Promise<CompanionOutput> {
  if (!input.message.trim()) {
    return {
      input,
      messages: [],
      responded: false,
    }
  }

  try {
    if (requireWebSearch && ctx.credentials.webSearchEngines.length === 0) {
      throw new Error(
        "Companion evals need a web search engine with its key (EXA_API_KEY and/or SERPER_API_KEY) for full web_search tool access"
      )
    }

    const { personaId, streamId } = await setupTestData(input, ctx)
    let createdThreadId: string | undefined

    const embeddingService = new EmbeddingService({ ai: ctx.ai })
    const userPreferencesService = new UserPreferencesService(ctx.pool)
    const workspaceAgent = new WorkspaceAgent({
      pool: ctx.pool,
      ai: ctx.ai,
      configResolver: ctx.configResolver,
      embeddingService,
      peopleResolver: new PeopleResolver({
        ai: ctx.ai,
        residency: new WorkspaceAIResidencyPolicy({ pool: ctx.pool }),
        availability: new DecisionsAvailability(),
      }),
    })
    const generalResearcher = new GeneralResearcher({ ai: ctx.ai, configResolver: ctx.configResolver })
    const recallOff = (input.preparedRecall ?? process.env.EVAL_PREPARED_RECALL) === "off"
    const memoExplorerService = new MemoExplorerService({
      pool: ctx.pool,
      host: createThreaMemoryHost({ residency: new WorkspaceAIResidencyPolicy({ pool: ctx.pool }) }),
      embeddingService,
      reranker: new Reranker({ ai: ctx.ai, subject: "knowledge memos", functionId: "memo-rerank" }),
    })
    const searchService = new SearchService({
      pool: ctx.pool,
      embeddingService,
      queryExpander: new SearchQueryExpander({ ai: ctx.ai }),
      relevanceScorer: new DecisionsRelevanceScorer({
        ai: ctx.ai,
        subject: "chat messages",
        functionId: "search-score",
      }),
      memoSearch: memoExplorerService,
      refiner: new SearchRefiner({ ai: ctx.ai }),
      streams: threaStreamGate,
    })

    const stubIo = { to: () => ({ to: () => ({ emit: () => {} }), emit: () => {} }) } as unknown as Server
    const traceEmitter = new TraceEmitter({ io: stubIo, pool: ctx.pool })

    const evalEventService = new EventService(ctx.pool)

    let runStartedAt = 0
    let firstReplyMs: number | undefined
    const createMessage: PersonaAgentDeps["createMessage"] = async (params) => {
      firstReplyMs ??= Date.now() - runStartedAt
      const message = await evalEventService.createMessage({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        authorId: params.authorId,
        authorType: params.authorType,
        ...(await buildAgentMessageContent({ pool: ctx.pool, ...params })),
        sources: params.sources,
        accessibleStreamIds: params.accessibleStreamIds,
      })
      return { id: message.id }
    }

    const editMessage: PersonaAgentDeps["editMessage"] = async (params) => {
      const message = await evalEventService.editMessageInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        ...(await buildAgentMessageContent({ pool: ctx.pool, ...params })),
        actorId: params.actorId,
        actorType: "persona",
        accessibleStreamIds: params.accessibleStreamIds,
      })
      return message ? { id: message.id } : null
    }

    const deleteMessage: PersonaAgentDeps["deleteMessage"] = async (params) => {
      const message = await evalEventService.deleteMessageInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        actorId: params.actorId,
        actorType: "persona",
      })
      return message ? { id: message.id } : null
    }

    const addReaction: PersonaAgentDeps["addReaction"] = async (params) => {
      const result = await evalEventService.addReactionInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        emoji: params.emoji,
        userId: params.actorId,
        actorType: "persona",
      })
      return result ? { id: result.message.id } : null
    }

    const removeReaction: PersonaAgentDeps["removeReaction"] = async (params) => {
      const result = await evalEventService.removeReactionInternal({
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        messageId: params.messageId,
        emoji: params.emoji,
        userId: params.actorId,
        actorType: "persona",
      })
      return result ? { id: result.message.id } : null
    }

    const createThread: PersonaAgentDeps["createThread"] = async (params) => {
      const threadId = generateStreamId()
      const parent = await StreamRepository.findById(ctx.pool, params.workspaceId, params.parentStreamId)
      await StreamRepository.insert(ctx.pool, {
        id: threadId,
        workspaceId: params.workspaceId,
        type: StreamTypes.THREAD,
        visibility: "private",
        companionMode: "off",
        createdBy: params.createdBy,
        parentStreamId: params.parentStreamId,
        rootStreamId: parent?.rootStreamId ?? params.parentStreamId,
        parentAnchorId: params.parentAnchorId,
      })
      await StreamMemberRepository.insert(ctx.pool, ctx.workspaceId, threadId, ctx.userId)
      createdThreadId = threadId
      return { id: threadId }
    }

    const stubStorage: StorageProvider = {
      getObjectSize: async () => 0,
      objectExists: async () => false,
      getObjectStat: async () => ({ sizeBytes: 0, etag: "stub-etag" }),
      getSignedDownloadUrl: async () => "",
      getObject: async () => Buffer.alloc(0),
      getObjectRange: async () => Buffer.alloc(0),
      getObjectStream: async () => {
        throw new Error("Not implemented in stub")
      },
      getObjectContent: async () => {
        throw new Error("Not implemented in stub")
      },
      putObject: async () => {},
      putObjectFile: async () => {},
      delete: async () => {},
      copyObject: async () => {},
      createMultipartUpload: async () => {
        throw new Error("Not implemented in stub")
      },
      getSignedUploadPartUrl: async () => {
        throw new Error("Not implemented in stub")
      },
      listUploadedParts: async () => {
        throw new Error("Not implemented in stub")
      },
      completeMultipartUpload: async () => {
        throw new Error("Not implemented in stub")
      },
      abortMultipartUpload: async () => {
        throw new Error("Not implemented in stub")
      },
      putObjectStream: async () => {
        throw new Error("Not implemented in stub")
      },
    }

    const attachmentService = new AttachmentService(
      ctx.pool,
      stubStorage,
      createMalwareScanner(stubStorage, { malwareScanEnabled: false })
    )
    const personaAgent = new PersonaAgent({
      configResolver: ctx.configResolver,
      aiResidency: new WorkspaceAIResidencyPolicy({ pool: ctx.pool }),
      loadModelEntitlements: async () => ({ premiumModels: true, lockedModels: true }),
      decisionsAvailability: new DecisionsAvailability(),
      pool: ctx.pool,
      ai: ctx.ai,
      traceEmitter,
      sessionAbortRegistry: new SessionAbortRegistry(),
      userPreferencesService,
      workspaceAgent,
      generalResearcher,
      searchService,
      attachmentService,
      memoExplorerService,
      preparedRecall: new PreparedRecall({
        analyticsReporter: new DisabledAnalyticsReporter(),
        memoExplorerService: recallOff ? { search: async () => [] } : memoExplorerService,
        scorer: new DecisionsRelevanceScorer({
          ai: ctx.ai,
          subject: "knowledge memos",
          question: PREPARED_RECALL_QUESTION,
          functionId: "prepared-recall-score",
        }),
      }),
      storage: stubStorage,
      modelRegistry: createModelRegistry(),
      webSearchEngines: ctx.credentials.webSearchEngines,
      guideArticles: loadGuideArticles(),
      createMessage,
      editMessage,
      deleteMessage,
      addReaction,
      removeReaction,
      createThread,
    })

    const runTurn = async (
      message: string
    ): Promise<
      CompanionTurn & { toolCalls: CompanionOutput["toolCalls"]; recalledMemoIds: string[]; error?: string }
    > => {
      const messageId = await postUserTurn(ctx, streamId, message, input.currentTime)
      const agentInput: PersonaAgentInput = {
        workspaceId: ctx.workspaceId,
        streamId,
        messageId,
        personaId,
        serverId: `eval-server-${ulid()}`,
        initiatingUserId: ctx.userId,
        purpose: input.trigger === "mention" ? { kind: "mention" } : { kind: "catch_up" },
        currentTime: input.currentTime ? new Date(input.currentTime) : undefined,
      }

      firstReplyMs = undefined
      runStartedAt = Date.now()
      const runResult = await personaAgent.run(agentInput)
      let error: string | undefined
      if (runResult.status === "failed") {
        const session = runResult.sessionId
          ? await AgentSessionRepository.findById(ctx.pool, ctx.workspaceId, runResult.sessionId)
          : null
        error = `agent session failed: ${session?.error ?? "no error recorded"}`
      }

      const responseStreamId = input.trigger === "mention" && createdThreadId ? createdThreadId : streamId
      const allMessages = await MessageRepository.list(ctx.pool, ctx.workspaceId, responseStreamId, { limit: 100 })
      const triggerMessage = allMessages.find((m) => m.id === messageId)
      const agentMessages = allMessages.filter(
        (m) => m.authorId === personaId && (!triggerMessage || m.sequence > triggerMessage.sequence)
      )

      const steps =
        runResult.sessionId == null
          ? []
          : await AgentSessionRepository.findStepsBySession(ctx.pool, ctx.workspaceId, runResult.sessionId)

      return {
        message,
        messages: agentMessages.map((m) => ({ content: m.contentMarkdown })),
        toolCalls: steps
          .filter((step) => step.stepType === "web_search" && step.completedAt !== null)
          .map((step) => ({
            name: "web_search",
            args: { query: typeof step.content === "string" ? step.content : undefined },
          })),
        trajectory: steps.map(toTrajectoryStep),
        recalledMemoIds: readRecalledMemoIds(steps),
        error,
      }
    }

    const earlierTurns: CompanionTurn[] = []
    for (const turn of input.earlierTurns ?? []) {
      const { message, messages, trajectory, error } = await runTurn(turn.message)
      if (error) throw new Error(`earlier turn "${turn.message}" failed: ${error}`)
      earlierTurns.push({ message, messages, trajectory })
    }
    const { messages, toolCalls, trajectory, recalledMemoIds, error } = await runTurn(input.message)

    return {
      input,
      messages,
      responded: messages.length > 0,
      toolCalls,
      trajectory,
      ...(earlierTurns.length > 0 ? { earlierTurns } : {}),
      firstReplyMs,
      recalledMemoIds,
      error,
    }
  } catch (error) {
    return {
      input,
      messages: [],
      responded: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const companionSuite: EvalSuite<CompanionInput, CompanionOutput, CompanionExpected> = {
  name: "companion",
  description: "Evaluates companion agent response quality across different contexts",

  cases: companionCases,

  task: (input, ctx) => runCompanionTask(input, ctx),

  evaluators: [
    shouldRespondEvaluator,
    contentContainsEvaluator,
    contentContainsAnyEvaluator,
    contentNotContainsEvaluator,
    brevityEvaluator,
    minWordsEvaluator,
    asksQuestionEvaluator,
    webSearchUsageEvaluator,
    webSearchQueryEvaluator,
    guideUsageEvaluator,
    wholePageReadEvaluator,
    lookupBeforeAnswerEvaluator,
    sessionAnswerEvaluator,
    ownClaimsEvaluator,
    createResponseQualityEvaluator(),
    createToneEvaluator(),
    createLanguageEvaluator(),
  ],

  runEvaluators: [accuracyEvaluator, responseDecisionAccuracyEvaluator, averageQualityEvaluator],

  defaultPermutations: [
    {
      model: COMPANION_MODEL_ID,
      temperature: COMPANION_TEMPERATURE,
    },
  ],
}
