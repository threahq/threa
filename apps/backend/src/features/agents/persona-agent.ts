import {
  audienceBrowses,
  type MemoAudience,
  type MemoExplorerService,
  type PreparedRecall,
  type SearchService,
} from "@threahq/memory"
import { threaMemoryQueries } from "../memos"
import type { Pool } from "pg"
import { z } from "zod"
import { withClient, withTransaction, type Querier } from "../../db"
import {
  AgentStepTypes,
  AgentToolNames,
  AuthorTypes,
  ConversationIntents,
  StreamTypes,
  SubagentFailureReasons,
  type AgentSessionRerunContext,
  type AgentToolEffect,
  type AuthorType,
  type ConversationDirective,
  type SourceItem,
  type TraceSource,
  AgentSessionStatuses,
} from "@threahq/types"
import type { UserPreferencesService } from "../user-preferences"
import type { WorkspaceIntegrationService } from "../workspace-integrations"
import {
  assertStreamWritable,
  onboardingStreamUniquenessKey,
  StreamPoliciesRepository,
  StreamRepository,
  resolveBriefStreamId,
} from "../streams"
import { MessageRepository, MessageVersionRepository } from "../messaging"
import { UserRepository } from "../workspaces"
import type { InjectionScreen } from "./injection-screen"
import type { WebSearchJudge } from "./web-search-judge"
import { resolveEligibleConversation } from "./companion/conversation-highlight"
import { messageLinkCalls } from "./companion/message-links"
import { PersonaRepository, resolveDraftTestPersona, type Persona } from "./persona-repository"
import { PersonaConfigDraftRepository } from "./persona-config-draft-repository"
import { AgentSessionRepository, type AgentSession } from "./session-repository"
import { StreamEventRepository } from "../streams"
import { AttachmentRepository } from "../attachments"
import { awaitAttachmentProcessing } from "../attachments"
import type { TraceEmitter } from "./trace-emitter"
import type { SessionAbortRegistry } from "./session-abort-registry"
import type {
  AI,
  CostContext,
  PageBrowser,
  WebSearchEngine,
  AIResidencyPolicy,
  ConfigResolver,
} from "@threahq/agent-runtime"
import { docHostFor, type DocAgentService } from "../docs"
import type { ConversationSummaryService } from "./conversation-summary-service"
import type { AttachmentService } from "../attachments"
import type { StorageProvider } from "../../lib/storage/s3-client"
import type { DecisionsAvailability, ModelRegistry } from "@threahq/agent-runtime"
import { WorkspaceAgent, type WorkspaceAgentResult } from "./researcher"
import { GeneralResearcher, GENERAL_RESEARCH_TOOL_POLICY, type GeneralResearchResult } from "./general-researcher"
import { logger } from "../../lib/logger"
import { truncateCodePoints } from "../../lib/truncate"
import { repairMessageReferences } from "@threahq/prosemirror"
import type { GuideArticle } from "@threahq/user-guide"
import {
  buildAgentContext,
  buildToolSet,
  withCompanionSession,
  type AgentContext,
  type WithSessionResult,
} from "./companion"
import { deriveTurnFlags, type TurnPurpose } from "./turn-purpose"
import { ONBOARDING_GREETING_OPENER } from "./companion/prompt/turn-purpose-prompt"
import { loadModelPlacement, resolveTurnModel, type ModelEntitlements } from "./turn-model"
import { resolveContextWindowPolicy } from "./context-window-policy"
import { resolveBagForStream, persistSnapshot, appendBagToSystemPrompt, type ResolvedBag } from "./context-bag"
import { renderAsideDrafts } from "./aside-drafts-context"
import {
  canOfferSubagentDelegation,
  canOfferUserSettings,
  bindStreamSandbox,
  createMemoizedGithubClient,
  createMemoizedLinearClient,
  isToolEnabled,
  type RunGeneralResearchOptions,
  type StreamSandboxDeps,
} from "./tools"
import { createSessionTraceProjector, type AgentRuntimeConfig, type NewMessageInfo } from "./runtime"
import { ToolGuardianService } from "./guardian/service"
import {
  InProcessTurnDriver,
  TurnDeliveries,
  TurnDigestCollector,
  generateTurnDigest,
  negotiateCapabilities,
  type TurnRequest,
  type TurnSink,
} from "@threahq/agent-runtime"
import type { SessionTrace } from "./trace-emitter"
import {
  SUPERSEDE_RESPONSE_VALIDATOR_MAX_TOKENS,
  SUPERSEDE_RESPONSE_VALIDATOR_MODEL_ID,
  SUPERSEDE_RESPONSE_VALIDATOR_TEMPERATURE,
  TURN_DIGEST_MODEL_ID,
} from "./config"

async function writesRequireBrowse(
  db: Querier,
  workspaceId: string,
  context: Pick<AgentContext, "memoAudienceBrowses" | "memoBrowseAudience">
): Promise<boolean> {
  return (
    context.memoAudienceBrowses ||
    (await audienceBrowses(db, threaMemoryQueries, workspaceId, context.memoBrowseAudience))
  )
}

const STUB_EFFECTS: AgentToolEffect[] = [
  { kind: "settings", target: "theme", before: "light", after: "dark" },
  { kind: "settings", target: "timezone", before: "Europe/Stockholm", after: "Europe/Copenhagen" },
  { kind: "delegation", label: "Plan out how to set up and use Threa", target: "dlg_stub" },
  { kind: "follow_up", label: "Check in on how things are going", target: "fu_stub" },
  { kind: "memo", label: "User test run: settings, delegation, follow-up", target: "memo_stub" },
]

const STUB_EFFECTS_CONTENT = "update_user_settings, delegate_task, schedule_follow_up, save_memo"

export interface PersonaAgentDeps {
  pool: Pool
  ai: AI
  traceEmitter: TraceEmitter
  sessionAbortRegistry: SessionAbortRegistry
  userPreferencesService: UserPreferencesService
  configResolver: ConfigResolver
  aiResidency: AIResidencyPolicy
  loadModelEntitlements: (workspaceId: string) => Promise<ModelEntitlements>
  decisionsAvailability: DecisionsAvailability
  workspaceAgent: WorkspaceAgent
  generalResearcher: GeneralResearcher
  searchService: SearchService
  conversationSummaryService: ConversationSummaryService
  preparedRecall: PreparedRecall
  attachmentService: AttachmentService
  memoExplorerService: MemoExplorerService
  storage: StorageProvider
  modelRegistry: ModelRegistry
  workspaceIntegrationService?: WorkspaceIntegrationService
  sandbox?: StreamSandboxDeps
  assertInitiatorWritable?: typeof assertStreamWritable
  webSearchEngines?: WebSearchEngine[]
  guideArticles?: readonly GuideArticle[]
  pageBrowser?: PageBrowser
  injectionScreen?: InjectionScreen
  webSearchJudge?: WebSearchJudge
  stubResponse?: string
  createMessage: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    authorId: string
    authorType: AuthorType
    content: string
    sources?: SourceItem[]
    sessionId?: string
    accessibleStreamIds: string[]
    conversation?: ConversationDirective
  }) => Promise<{ id: string }>
  editMessage: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
    content: string
    accessibleStreamIds: string[]
  }) => Promise<{ id: string } | null>
  deleteMessage: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    actorId: string
  }) => Promise<{ id: string } | null>
  addReaction: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    emoji: string
    actorId: string
  }) => Promise<{ id: string } | null>
  removeReaction: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    messageId: string
    emoji: string
    actorId: string
  }) => Promise<{ id: string } | null>
  createThread: (params: {
    initiatingUserId: string
    workspaceId: string
    parentStreamId: string
    parentAnchorId: string
    createdBy: string
  }) => Promise<{ id: string }>
  scheduleFollowUp?: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    personaId: string
    sessionId: string
    sourceConversationId: string | null
    note: string
    scheduledFor: Date
  }) => Promise<import("./tools/tool-deps").ScheduleFollowUpToolResult>
  listFollowUps?: (params: {
    workspaceId: string
    streamId: string
  }) => Promise<import("./tools/tool-deps").FollowUpSummary[]>
  cancelFollowUp?: (params: {
    workspaceId: string
    streamId: string
    followUpId: string
  }) => Promise<import("./tools/tool-deps").CancelFollowUpToolResult>
  updateFollowUp?: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    followUpId: string
    note?: string
    scheduledFor?: Date
  }) => Promise<import("./tools/tool-deps").UpdateFollowUpToolResult>
  loadFollowUp?: (params: {
    workspaceId: string
    followUpId: string
  }) => Promise<{ note: string; scheduledFor: Date } | null>
  updateBrief?: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    requestedStreamId: string
    personaId: string
    content: string
    reason: string
    expectedVersion: number
  }) => Promise<import("./tools/tool-deps").UpdateStreamBriefToolResult>
  docAgent?: DocAgentService
  delegateTask?: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    personaId: string
    sessionId: string
    sourceConversationId: string | null
    invokingUserId: string
    accessibleStreamIds: string[]
    title: string
    brief: string
    contextRefs: string[]
  }) => Promise<import("./tools/tool-deps").DelegateTaskToolResult>
  loadActiveSubagentRun?: (params: { workspaceId: string; threadStreamId: string }) => Promise<{
    id: string
    personaId: string
    model: string
    title: string
    brief: string
    parentStreamId: string
    createdBy: string
  } | null>
  loadSubagentModels?: (params: { workspaceId: string; userId: string }) => Promise<string[]>
  delegateToModel?: (params: {
    workspaceId: string
    parentStreamId: string
    parentSessionId: string | null
    triggerMessageId: string | null
    sourceConversationId: string | null
    personaId: string
    invokingUserId: string
    model: string
    title: string
    brief: string
  }) => Promise<import("./tools/tool-deps").StartSubagentToolResult>
  reportSubagentBack?: (params: {
    workspaceId: string
    subagentId: string
    resultMessageId: string
  }) => Promise<import("./tools/tool-deps").ReportBackToolResult>
  failSubagentForThread?: (params: {
    client: Querier
    workspaceId: string
    threadStreamId: string
    reason: import("@threahq/types").SubagentFailureReason
  }) => Promise<unknown>
  noteSubagentSpoke?: (params: {
    client: Querier
    workspaceId: string
    threadStreamId: string
    at: Date
  }) => Promise<unknown>
  saveMemo?: (params: {
    initiatingUserId: string
    workspaceId: string
    streamId: string
    sessionId: string | null
    sourceStreamIds: string[]
    provenanceStreamIds: string[]
    audience: MemoAudience | null
    requiresBrowse: boolean
    title: string
    abstract: string
    keyPoints: string[]
    tags: string[]
    knowledgeType: import("@threahq/types").KnowledgeType
    sourceMessageIds: string[]
    invokingUserId?: string | null
    scope?: import("@threahq/types").MemoScope
  }) => Promise<import("./tools/tool-deps").SaveMemoToolResult>
}

export interface PersonaAgentInput {
  workspaceId: string
  streamId: string
  messageId: string
  personaId: string
  serverId: string
  purpose: TurnPurpose
  initiatingUserId: string
  currentTime?: Date
  attempt?: number
  maxAttempts?: number
}

export interface PersonaAgentResult {
  sessionId: string | null
  messagesSent: number
  sentMessageIds: string[]
  status: "completed" | "failed" | "skipped"
  skipReason?: string
  lastSeenSequence?: bigint
  retryable?: boolean
  streamId?: string
  personaId?: string
}

interface SupersededMessagePlan {
  messageIds: string[]
  nextIndex: number
  supersededSession: AgentSession
}

export class PersonaAgent {
  private readonly turnDriver: InProcessTurnDriver

  constructor(private readonly deps: PersonaAgentDeps) {
    this.turnDriver = new InProcessTurnDriver({ ai: deps.ai })
  }

  async run(input: PersonaAgentInput): Promise<PersonaAgentResult> {
    const {
      pool,
      ai,
      traceEmitter,
      sessionAbortRegistry,
      userPreferencesService,
      workspaceAgent,
      generalResearcher,
      searchService,
      conversationSummaryService,
      preparedRecall,
      attachmentService,
      memoExplorerService,
      storage,
      modelRegistry,
      workspaceIntegrationService,
      sandbox,
      webSearchEngines,
      guideArticles,
      pageBrowser,
      injectionScreen,
      webSearchJudge,
      stubResponse,
      createMessage,
      editMessage,
      deleteMessage,
      addReaction,
      removeReaction,
      createThread,
      scheduleFollowUp,
      listFollowUps,
      cancelFollowUp,
      updateFollowUp,
      loadFollowUp,
      updateBrief,
      docAgent,
      delegateTask,
      loadActiveSubagentRun,
      loadSubagentModels,
      delegateToModel,
      reportSubagentBack,
      saveMemo,
    } = this.deps
    const { workspaceId, streamId, messageId, personaId, serverId, purpose, currentTime, attempt, maxAttempts } = input
    const supersedesSessionId = purpose.kind === "supersede_rerun" ? purpose.supersedesSessionId : undefined
    const rerunContext = purpose.kind === "supersede_rerun" ? purpose.rerunContext : undefined

    const precheck = await withClient(pool, async (client) => {
      let persona: Persona | null = null
      if (purpose.kind === "draft_test") {
        const draft = await PersonaConfigDraftRepository.findById(client, workspaceId, purpose.draftId)
        const savedBase = await PersonaRepository.findById(client, workspaceId, personaId)
        persona = resolveDraftTestPersona(draft, personaId, workspaceId, savedBase) ?? savedBase
      }
      if (!persona) {
        persona = await PersonaRepository.findById(client, workspaceId, personaId)
      }
      if (!persona || persona.status !== "active") {
        return { skip: true as const, reason: "persona not found or inactive" }
      }

      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) {
        return { skip: true as const, reason: "stream not found" }
      }
      if (purpose.kind === "onboarding_greeting" && (stream.messageCount ?? 0) > 0) {
        return { skip: true as const, reason: "onboarding stream already has messages" }
      }
      const isOnboardingTour =
        stream.type === StreamTypes.SCRATCHPAD &&
        (stream.messageCount ?? 0) <= 3 &&
        (
          await StreamRepository.findByUniquenessKey(
            client,
            workspaceId,
            onboardingStreamUniquenessKey(stream.createdBy)
          )
        )?.id === stream.id

      const latestSequence = await StreamEventRepository.getLatestSequence(client, workspaceId, streamId)
      const triggerMessageRevision = await MessageVersionRepository.getCurrentRevision(client, workspaceId, messageId)

      const policyStreamId = stream.type === StreamTypes.THREAD ? (stream.rootStreamId ?? streamId) : streamId
      const streamToolPolicy = await StreamPoliciesRepository.getToolPolicy(client, workspaceId, stream)

      const rootStream =
        policyStreamId === streamId ? stream : await StreamRepository.findById(client, workspaceId, policyStreamId)
      const rootStreamType = rootStream?.type ?? null
      const rootStreamCreatedBy = rootStream?.createdBy ?? null

      return {
        skip: false as const,
        persona,
        stream,
        initialSequence: latestSequence ?? BigInt(0),
        triggerMessageRevision,
        streamToolPolicy,
        rootStreamType,
        rootStreamCreatedBy,
        isOnboardingTour,
      }
    })

    if (precheck.skip) {
      if (purpose.kind === "subagent_kickoff" && this.deps.failSubagentForThread) {
        await withTransaction(pool, (client) =>
          this.deps.failSubagentForThread!({
            client,
            workspaceId,
            threadStreamId: streamId,
            reason: SubagentFailureReasons.KICKOFF_FAILED,
          })
        )
      }
      return {
        sessionId: null,
        messagesSent: 0,
        sentMessageIds: [],
        status: "skipped",
        skipReason: precheck.reason,
      }
    }

    const {
      persona,
      stream,
      initialSequence,
      triggerMessageRevision,
      streamToolPolicy,
      rootStreamType,
      rootStreamCreatedBy,
      isOnboardingTour,
    } = precheck
    const docHostId = await docHostFor(pool, workspaceId, stream, rootStreamType)
    const listedDocHostId = docAgent && isToolEnabled(persona.enabledTools, AgentToolNames.READ_DOC) ? docHostId : null

    const threadSubagentRun =
      stream.type === StreamTypes.THREAD && loadActiveSubagentRun
        ? await loadActiveSubagentRun({ workspaceId, threadStreamId: streamId })
        : null
    const activeSubagentRun = threadSubagentRun?.personaId === persona.id ? threadSubagentRun : null

    let followUpContext: { note: string; scheduledFor: Date } | undefined
    if (purpose.kind === "follow_up") {
      const followUp = loadFollowUp ? await loadFollowUp({ workspaceId, followUpId: purpose.followUpId }) : null
      if (followUp) {
        followUpContext = { note: followUp.note, scheduledFor: followUp.scheduledFor }
      } else {
        logger.warn(
          { workspaceId, followUpId: purpose.followUpId, streamId },
          "Fired follow-up row not found or loader unbound; running as a plain catch-up turn"
        )
      }
    }
    const isFollowUp = followUpContext !== undefined

    const subagentKickoffBrief =
      purpose.kind === "subagent_kickoff" && activeSubagentRun?.id === purpose.subagentRunId
        ? { title: activeSubagentRun.title, brief: activeSubagentRun.brief }
        : undefined
    if (purpose.kind === "subagent_kickoff" && !subagentKickoffBrief) {
      logger.info(
        { workspaceId, streamId, personaId: persona.id, subagentRunId: purpose.subagentRunId },
        "Subagent kickoff skipped: the run is no longer active for this persona"
      )
      return {
        sessionId: null,
        messagesSent: 0,
        sentMessageIds: [],
        status: "skipped",
        skipReason: "subagent_run_not_active",
      }
    }

    let invokingUserOverride: string | undefined
    if (subagentKickoffBrief) invokingUserOverride = activeSubagentRun?.createdBy
    else if (purpose.kind === "onboarding_greeting") invokingUserOverride = input.initiatingUserId

    const sessionOptions = (targetStreamId: string, targetInitialSequence: bigint) => ({
      pool,
      triggerMessageId: messageId,
      streamId: targetStreamId,
      rootStreamId: stream.rootStreamId ?? stream.id,
      personaId: persona.id,
      personaName: persona.name,
      workspaceId,
      serverId,
      initialSequence: targetInitialSequence,
      triggerMessageRevision,
      supersedesSessionId,
      rerunContext,
      attempt,
      maxAttempts,
      onCompletedWithMessages:
        activeSubagentRun && this.deps.noteSubagentSpoke
          ? (db: Querier, at: Date) =>
              this.deps.noteSubagentSpoke!({ client: db, workspaceId, threadStreamId: targetStreamId, at }).then(
                () => undefined
              )
          : undefined,
      onTerminalFailure:
        activeSubagentRun && this.deps.failSubagentForThread
          ? async (db: Querier) => {
              await this.deps.failSubagentForThread!({
                client: db,
                workspaceId,
                threadStreamId: targetStreamId,
                reason: SubagentFailureReasons.TURN_FAILED,
              })
            }
          : undefined,
    })

    const isChannelMention = purpose.kind === "mention" && stream.type === StreamTypes.CHANNEL
    let sessionStreamId = streamId
    let parentStreamId: string | undefined
    let parentMessageId: string | undefined
    let eagerThreadDenialResult: WithSessionResult | null = null
    if (isChannelMention) {
      try {
        const thread = await createThread({
          initiatingUserId: input.initiatingUserId,
          workspaceId,
          parentStreamId: streamId,
          parentAnchorId: messageId,
          createdBy: persona.id,
        })
        sessionStreamId = thread.id
        parentStreamId = streamId
        parentMessageId = messageId
        logger.info({ threadId: thread.id, streamId, messageId }, "Created thread for channel mention (eager)")
      } catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error ? error.code : null
        if (code !== "STREAM_READ_ONLY" && code !== "STREAM_NOT_FOUND") throw error
        eagerThreadDenialResult = await withCompanionSession(sessionOptions(streamId, initialSequence), async () => {
          throw error
        })
      }
    } else if (stream.type === StreamTypes.THREAD && stream.parentStreamId && stream.parentAnchorId) {
      parentStreamId = stream.parentStreamId
      parentMessageId = stream.parentAnchorId ?? undefined
    }

    const finalizeSessionResult = (result: WithSessionResult): PersonaAgentResult => {
      if (
        result.status === "completed" ||
        result.status === "failed" ||
        (result.status === "skipped" && result.sessionId)
      ) {
        traceEmitter
          .forSession({
            sessionId: result.sessionId!,
            workspaceId,
            streamId: sessionStreamId,
            triggerMessageId: messageId,
            personaName: persona.name,
            parentStreamId,
            parentMessageId,
          })
          .notifyActivityEnded()
      }

      switch (result.status) {
        case "skipped":
          return {
            sessionId: result.sessionId,
            messagesSent: 0,
            sentMessageIds: [],
            status: "skipped",
            skipReason: result.reason,
          }

        case "failed":
          return {
            sessionId: result.sessionId,
            messagesSent: 0,
            sentMessageIds: [],
            status: "failed",
            retryable: result.retryable,
          }

        case "completed":
          return {
            sessionId: result.sessionId,
            messagesSent: result.messagesSent,
            sentMessageIds: result.sentMessageIds,
            status: "completed",
            lastSeenSequence: result.lastSeenSequence,
            streamId,
            personaId,
          }
      }
    }

    if (eagerThreadDenialResult) return finalizeSessionResult(eagerThreadDenialResult)

    const result = await withCompanionSession(
      sessionOptions(sessionStreamId, isChannelMention ? BigInt(0) : initialSequence),
      async (session, db, reportTurnModel) => {
        const trace = traceEmitter.forSession({
          sessionId: session.id,
          workspaceId,
          streamId: sessionStreamId,
          triggerMessageId: messageId,
          personaName: persona.name,
          parentStreamId,
          parentMessageId,
        })
        trace.notifyActivityStarted()

        await withTransaction(db, (tx) =>
          (this.deps.assertInitiatorWritable ?? assertStreamWritable)(tx, {
            workspaceId,
            streamId: sessionStreamId,
            principal: { kind: "user", userId: input.initiatingUserId },
          })
        )

        const policy = await withClient(pool, (client) => resolveContextWindowPolicy(client, { stream }))

        const agentContext = await buildAgentContext(
          { db: pool, userPreferencesService, conversationSummaryService, preparedRecall },
          {
            workspaceId,
            streamId,
            stream,
            messageId,
            persona,
            purpose,
            policy,
            currentTime,
            followUp: followUpContext,
            subagentBrief: subagentKickoffBrief ? { title: subagentKickoffBrief.title } : undefined,
            invokingUserOverride,
            subagentModel: activeSubagentRun?.model,
            docScope: listedDocHostId ? { hostStreamId: listedDocHostId, userId: input.initiatingUserId } : null,
          }
        )

        const bagCostContext: CostContext = {
          workspaceId,
          userId: agentContext.invokingUserId,
          sessionId: session.id,
          origin: agentContext.invokingUserId ? "user" : "system",
        }
        const resolvedBag: ResolvedBag | null = await resolveBagForStream(
          { pool, ai, costContext: bagCostContext },
          streamId
        )

        const contextMessageIds = agentContext.streamContext.conversationHistory.map((m) => m.id)
        await AgentSessionRepository.updateContextMessageIds(pool, workspaceId, session.id, contextMessageIds)

        let initialContext: NonNullable<AgentRuntimeConfig["initialContext"]> | undefined
        if (agentContext.streamContext.conversationHistory.length > 0) {
          const history = agentContext.streamContext.conversationHistory
          const triggerIdx = history.findIndex((m) => m.id === messageId)
          const contextMessages = triggerIdx >= 0 ? history.slice(Math.max(0, triggerIdx - 4)) : history.slice(-5)

          const attachedContext = resolvedBag
            ? {
                refs: resolvedBag.refs.map((ref) => ({
                  kind: ref.kind,
                  streamId: ref.streamId,
                  conversationId: ref.conversationId,
                  fromMessageId: ref.fromMessageId,
                  toMessageId: ref.toMessageId,
                  originMessageId: ref.originMessageId,
                  source: ref.source,
                  messages: ref.items.map((m) => ({
                    messageId: m.messageId,
                    authorName: m.authorName,
                    createdAt: m.createdAt,
                    content: truncateCodePoints(m.contentMarkdown, 300),
                  })),
                })),
              }
            : undefined

          initialContext = {
            messages: contextMessages.map((m) => ({
              messageId: m.id,
              authorName: agentContext.authorNames.get(m.authorId) ?? "Unknown",
              authorType: m.authorType,
              createdAt: m.createdAt.toISOString(),
              content: m.contentMarkdown,
              isTrigger: m.id === messageId,
            })),
            extras: {
              rerunContext: toTraceRerunContext(rerunContext),
              ...(attachedContext && { attachedContext }),
              ...(agentContext.recalledMemos.length > 0 && {
                recalledMemos: agentContext.recalledMemos.map(
                  (memo): TraceSource => ({
                    type: "workspace_memo",
                    title: memo.title,
                    memoId: memo.id,
                    snippet: truncateCodePoints(memo.abstract, 200),
                  })
                ),
              }),
            },
          }
        }

        let runWorkspaceAgent:
          | ((
              query: string,
              opts: { signal: AbortSignal; onSubstep: (text: string) => void; deadlineAt: number }
            ) => Promise<WorkspaceAgentResult>)
          | undefined
        if (agentContext.triggerMessage && agentContext.invokingUserId) {
          const capturedInvokingUserId = agentContext.invokingUserId
          runWorkspaceAgent = (query, { signal, onSubstep, deadlineAt }) =>
            workspaceAgent.search({
              workspaceId,
              streamId,
              query,
              conversationHistory: agentContext.streamContext.conversationHistory,
              invokingUserId: capturedInvokingUserId,
              signal,
              onSubstep,
              deadlineAt,
              timezone: agentContext.streamContext.temporal?.timezone,
            })
        }

        const targetStreamId = sessionStreamId
        const supersededMessagePlan = await this.loadSupersededMessagePlan(db, {
          workspaceId,
          supersedesSessionId,
          streamId: targetStreamId,
          personaId: persona.id,
          triggerMessageId: messageId,
        })
        const isSupersedeRerun = !!supersededMessagePlan

        let effectivePurpose: TurnPurpose = purpose
        if (purpose.kind === "supersede_rerun" && !isSupersedeRerun) effectivePurpose = { kind: "catch_up" }
        else if (purpose.kind === "follow_up" && !isFollowUp) effectivePurpose = { kind: "catch_up" }
        if (effectivePurpose.kind === "catch_up" && isOnboardingTour) effectivePurpose = { kind: "onboarding_tour" }
        const turnFlags = deriveTurnFlags(effectivePurpose)

        const turnModel = resolveTurnModel(persona, {
          purpose: effectivePurpose,
          supersededSession: supersededMessagePlan?.supersededSession ?? null,
          activeSubagentModel: activeSubagentRun?.model ?? null,
          ...(await loadModelPlacement(
            {
              modelRegistry,
              aiResidency: this.deps.aiResidency,
              canRunModel: (model) => ai.canRunModel(model),
              loadModelEntitlements: this.deps.loadModelEntitlements,
            },
            workspaceId
          )),
          providerFailedModel: session.providerFailedModel,
        })
        reportTurnModel(turnModel.model)
        if (turnModel.escalated) {
          const escalationStep = await trace.startStep({
            stepType: AgentStepTypes.MODEL_ESCALATED,
            content: JSON.stringify({
              fromModel: turnModel.fromModel,
              toModel: turnModel.model,
              cause: turnModel.cause,
              personaId: persona.id,
            }),
          })
          await escalationStep.complete({})
        }

        let triggerConversationResolved = false
        let triggerConversationId: string | null = null
        const resolveTriggerConversationId = async (): Promise<string | null> => {
          if (triggerConversationResolved) return triggerConversationId
          triggerConversationResolved = true
          if (agentContext.triggerMessage) {
            const anchor = await resolveEligibleConversation(db, {
              workspaceId,
              preferMessageId: agentContext.triggerMessage.id,
              windowMessageIds: contextMessageIds,
              isEligible: () => true,
            })
            triggerConversationId = anchor?.id ?? null
          }
          return triggerConversationId
        }

        const doSendMessage = async (msgInput: { content: string; sources: SourceItem[] }) => {
          const latestSession = await AgentSessionRepository.findById(db, workspaceId, session.id)
          if (!latestSession || latestSession.status !== AgentSessionStatuses.RUNNING) {
            throw new Error(`Session ${session.id} is no longer running`)
          }

          const reusableMessageId = supersededMessagePlan?.messageIds[supersededMessagePlan.nextIndex]
          if (reusableMessageId) {
            supersededMessagePlan.nextIndex += 1

            try {
              const editedMessage = await editMessage({
                initiatingUserId: input.initiatingUserId,
                workspaceId,
                streamId: targetStreamId,
                messageId: reusableMessageId,
                actorId: persona.id,
                content: msgInput.content,
                accessibleStreamIds: agentContext.accessibleStreamIds ? [...agentContext.accessibleStreamIds] : [],
              })
              if (editedMessage) {
                return { messageId: editedMessage.id, operation: "edited" as const }
              }
            } catch (err) {
              logger.warn(
                { err, sessionId: session.id, supersedesSessionId, messageId: reusableMessageId },
                "Failed to edit superseded message; creating a new message instead"
              )
            }
          }

          const declaredConversationId = await resolveTriggerConversationId()
          const message = await createMessage({
            initiatingUserId: input.initiatingUserId,
            workspaceId,
            streamId: targetStreamId,
            authorId: persona.id,
            authorType: AuthorTypes.PERSONA,
            content: msgInput.content,
            sources: msgInput.sources,
            sessionId: session.id,
            ...(declaredConversationId && {
              conversation: { intent: ConversationIntents.EXISTING, conversationId: declaredConversationId },
            }),
            accessibleStreamIds: agentContext.accessibleStreamIds ? [...agentContext.accessibleStreamIds] : [],
          })
          return { messageId: message.id, operation: "created" as const }
        }

        let workspaceDeps: import("./tools/tool-deps").WorkspaceToolDeps | undefined
        if (
          agentContext.invokingUserId &&
          agentContext.accessibleStreamIds &&
          agentContext.peopleViewer &&
          agentContext.memoAudience
        ) {
          workspaceDeps = {
            db,
            workspaceId,
            accessibleStreamIds: [...agentContext.accessibleStreamIds],
            invokingUserId: agentContext.invokingUserId,
            memoViewerUserId: agentContext.memoViewerUserId,
            memoAudience: agentContext.memoAudience,
            peopleViewer: agentContext.peopleViewer,
            searchService,
            attachmentService,
            memoExplorer: memoExplorerService,
            storage,
          }
        }

        const reactionDeps: import("./tools/tool-deps").ReactionToolDeps = {
          addReaction: ({ streamId: targetStream, messageId: targetMessage, emoji }) =>
            addReaction({
              initiatingUserId: input.initiatingUserId,
              workspaceId,
              streamId: targetStream,
              messageId: targetMessage,
              emoji,
              actorId: persona.id,
            }),
          removeReaction: ({ streamId: targetStream, messageId: targetMessage, emoji }) =>
            removeReaction({
              initiatingUserId: input.initiatingUserId,
              workspaceId,
              streamId: targetStream,
              messageId: targetMessage,
              emoji,
              actorId: persona.id,
            }),
        }

        const followUpDeps: import("./tools/tool-deps").FollowUpToolDeps | undefined =
          scheduleFollowUp && listFollowUps && cancelFollowUp && updateFollowUp
            ? {
                scheduleFollowUp: async ({ note, scheduledFor }) =>
                  scheduleFollowUp({
                    initiatingUserId: input.initiatingUserId,
                    workspaceId,
                    streamId: session.streamId,
                    personaId: persona.id,
                    sessionId: session.id,
                    sourceConversationId: await resolveTriggerConversationId(),
                    note,
                    scheduledFor,
                  }),
                listFollowUps: () => listFollowUps({ workspaceId, streamId: session.streamId }),
                cancelFollowUp: ({ followUpId }) =>
                  cancelFollowUp({ workspaceId, streamId: session.streamId, followUpId }),
                updateFollowUp: ({ followUpId, note, scheduledFor }) =>
                  updateFollowUp({
                    initiatingUserId: input.initiatingUserId,
                    workspaceId,
                    streamId: session.streamId,
                    followUpId,
                    note,
                    scheduledFor,
                  }),
              }
            : undefined

        const briefStreamId = resolveBriefStreamId(stream)
        const briefDeps: import("./tools/tool-deps").UpdateStreamBriefToolDeps | undefined = updateBrief
          ? {
              updateBrief: ({ content, reason, expectedVersion }) =>
                updateBrief({
                  initiatingUserId: input.initiatingUserId,
                  workspaceId,
                  streamId: briefStreamId,
                  requestedStreamId: session.streamId,
                  personaId: persona.id,
                  content,
                  reason,
                  expectedVersion,
                }),
            }
          : undefined

        const docDeps = docHostId
          ? docAgent?.forTurn({
              workspaceId,
              hostStreamId: docHostId,
              invokingUserId: input.initiatingUserId,
              personaId: persona.id,
            })
          : undefined

        const delegationUserId = agentContext.invokingUserId
        const delegationStreamIds = agentContext.accessibleStreamIds
        const delegateDeps: import("./tools/tool-deps").DelegateTaskToolDeps | undefined =
          delegateTask && delegationUserId && delegationStreamIds && !stream.e2eEnabled
            ? {
                delegateTask: async ({ title, brief, contextRefs }) =>
                  delegateTask({
                    initiatingUserId: input.initiatingUserId,
                    workspaceId,
                    streamId: session.streamId,
                    personaId: persona.id,
                    sessionId: session.id,
                    sourceConversationId: await resolveTriggerConversationId(),
                    invokingUserId: delegationUserId,
                    accessibleStreamIds: [...delegationStreamIds],
                    title,
                    brief,
                    contextRefs,
                  }),
              }
            : undefined

        const subagentUserId = agentContext.invokingUserId
        const offerSubagentDelegation = canOfferSubagentDelegation({
          wired: Boolean(delegateToModel && loadSubagentModels),
          invokingUserId: subagentUserId,
          e2eEnabled: stream.e2eEnabled === true,
          insideSubagentThread: threadSubagentRun !== null,
        })
        const subagentModels =
          offerSubagentDelegation && loadSubagentModels && subagentUserId
            ? await loadSubagentModels({ workspaceId, userId: subagentUserId })
            : []
        const subagentDelegationDeps: import("./tools/tool-deps").StartSubagentToolDeps | undefined =
          offerSubagentDelegation && delegateToModel && subagentUserId && subagentModels.length > 0
            ? {
                allowedModels: subagentModels,
                delegateToModel: async ({ model, title, brief }) =>
                  delegateToModel({
                    workspaceId,
                    parentStreamId: session.streamId,
                    parentSessionId: session.id,
                    triggerMessageId: agentContext.triggerMessage?.id ?? null,
                    sourceConversationId: await resolveTriggerConversationId(),
                    personaId: persona.id,
                    invokingUserId: subagentUserId,
                    model,
                    title,
                    brief,
                  }),
              }
            : undefined

        const reportBackDeps: import("./tools/tool-deps").ReportBackToolDeps | undefined =
          activeSubagentRun && reportSubagentBack
            ? {
                reportBack: async ({ summary }) => {
                  const message = await doSendMessage({ content: summary, sources: [] })
                  return reportSubagentBack({
                    workspaceId,
                    subagentId: activeSubagentRun.id,
                    resultMessageId: message.messageId,
                  })
                },
              }
            : undefined

        const settingsUserId = agentContext.invokingUserId
        const settingsDeps: import("./tools/tool-deps").UpdateUserSettingsToolDeps | undefined =
          settingsUserId &&
          canOfferUserSettings({
            rootStreamType,
            rootStreamCreatedBy,
            invokingUserId: settingsUserId,
            rerunCause: rerunContext?.cause,
            e2eEnabled: stream.e2eEnabled === true,
          })
            ? {
                updateSettings: async (patch) => {
                  const before = await this.deps.userPreferencesService.getPreferences(workspaceId, settingsUserId)
                  const after = await this.deps.userPreferencesService.updatePreferences(
                    workspaceId,
                    settingsUserId,
                    patch
                  )
                  return { before, after }
                },
              }
            : undefined

        const sandboxDeps = sandbox
          ? bindStreamSandbox(sandbox, {
              workspaceId,
              streamId: session.streamId,
              sealed: stream.e2eEnabled === true,
              streamToolPolicy,
              personaId: persona.id,
              sessionId: session.id,
              invokingUserId: agentContext.invokingUserId ?? null,
              capturedStreamIds: [...(agentContext.accessibleStreamIds ?? [])],
            })
          : undefined

        const saveMemoStreamIds = Array.from(new Set([session.streamId, resolveBriefStreamId(stream)]))

        const digestCollector = new TurnDigestCollector()
        const disclosedStreamRefs = () =>
          [
            ...new Set([
              streamId,
              ...agentContext.contextStreamIds,
              ...(resolvedBag?.refs ?? []).map((ref) => ref.streamId),
              ...digestCollector.provenanceStreamIds,
            ]),
          ].map((id) => ({ type: "stream", id }))

        const saveMemoDeps: import("./tools/tool-deps").SaveMemoToolDeps | undefined = saveMemo
          ? {
              saveMemo: async (params) =>
                saveMemo({
                  initiatingUserId: input.initiatingUserId,
                  workspaceId,
                  streamId: session.streamId,
                  sessionId: session.id,
                  sourceStreamIds: saveMemoStreamIds,
                  provenanceStreamIds: [...agentContext.carriedSourceStreamIds, ...digestCollector.provenanceStreamIds],
                  audience: agentContext.memoAudience ?? null,
                  requiresBrowse: await writesRequireBrowse(pool, workspaceId, agentContext),
                  invokingUserId: agentContext.invokingUserId,
                  ...params,
                }),
            }
          : undefined

        const turn = { workspaceId, userId: agentContext.invokingUserId, sessionId: session.id }
        const screenOutput = injectionScreen?.forTurn(turn)
        const judgeSearch = webSearchJudge?.forTurn(turn)

        const integrations =
          agentContext.roomShared || !agentContext.memoAudienceBrowses ? undefined : workspaceIntegrationService
        const githubDeps = integrations
          ? { workspaceId, getClient: createMemoizedGithubClient(integrations, workspaceId) }
          : undefined
        const linearDeps = integrations
          ? { workspaceId, getClient: createMemoizedLinearClient(integrations, workspaceId) }
          : undefined
        const hasDeps = (toolName: string) => {
          if (toolName.startsWith("github_")) return Boolean(githubDeps)
          if (toolName.startsWith("linear_")) return Boolean(linearDeps)
          return true
        }

        let runGeneralResearch:
          | ((query: string, opts: RunGeneralResearchOptions) => Promise<GeneralResearchResult>)
          | undefined
        if (agentContext.triggerMessage && agentContext.invokingUserId) {
          const researcherEnabledTools = GENERAL_RESEARCH_TOOL_POLICY.filter(hasDeps)
          const { tools: researcherTools } = negotiateCapabilities({
            streamPolicy: streamToolPolicy,
            tools: buildToolSet({
              enabledTools: researcherEnabledTools,
              webSearchEngines,
              pageBrowser,
              screenOutput,
              judgeSearch,
              currentTime: agentContext.streamContext.temporal?.currentTime,
              timezone: agentContext.streamContext.temporal?.timezone,
              workspace: workspaceDeps,
              github: githubDeps,
              linear: linearDeps,
              supportsVision: false,
            }),
          })
          const researchCostContext: CostContext = {
            workspaceId,
            userId: agentContext.invokingUserId,
            sessionId: session.id,
            origin: "user",
          }
          const conversationContext = formatConversationContext(
            agentContext.streamContext.conversationHistory,
            agentContext.authorNames
          )
          runGeneralResearch = (query, { signal, onSubstep, deadlineAt }) =>
            generalResearcher.research({
              workspaceId,
              query,
              conversationContext,
              tools: researcherTools,
              modelId: turnModel.model,
              costContext: researchCostContext,
              signal,
              deadlineAt,
              onSubstep,
            })
        }

        const { tools } = negotiateCapabilities({
          streamPolicy: streamToolPolicy,
          tools: buildToolSet({
            enabledTools: agentContext.memoAudienceBrowses
              ? persona.enabledTools
              : (persona.enabledTools?.filter(hasDeps) ?? null),
            webSearchEngines,
            guideArticles,
            pageBrowser,
            screenOutput,
            judgeSearch,
            currentTime: agentContext.streamContext.temporal?.currentTime,
            timezone: agentContext.streamContext.temporal?.timezone,
            runWorkspaceAgent,
            runGeneralResearch,
            workspace: workspaceDeps,
            reactions: reactionDeps,
            followUps: followUpDeps,
            brief: briefDeps,
            briefVersion: agentContext.streamBrief?.version ?? 0,
            docs: docDeps,
            delegation: delegateDeps,
            subagentDelegation: subagentDelegationDeps,
            reportBack: reportBackDeps,
            saveMemo: saveMemoDeps,
            settings: settingsDeps,
            sandbox: sandboxDeps,
            github: githubDeps,
            linear: linearDeps,
            supportsVision: modelRegistry.supportsVision(turnModel.model),
            reviewReadUrlEgress: true,
          }),
        })

        if (stubResponse) {
          const step = await trace.startStep({ stepType: AgentStepTypes.TOOL_CALL, content: STUB_EFFECTS_CONTENT })
          await step.effects(STUB_EFFECTS)
          await step.complete({ content: STUB_EFFECTS_CONTENT })

          const msg = await doSendMessage({ content: stubResponse, sources: [] })
          return {
            messagesSent: 1,
            sentMessageIds: [msg.messageId],
            lastSeenSequence: session.lastSeenSequence ?? initialSequence,
          }
        }

        const model = ai.getLanguageModel(turnModel.model)
        const parsed = ai.parseModel(turnModel.model)

        const asideDrafts =
          stream.type === StreamTypes.ASIDE
            ? await renderAsideDrafts(pool, {
                workspaceId,
                asideId: streamId,
                ownerId: stream.createdBy,
                temporal: agentContext.streamContext.temporal,
              })
            : null

        const withBag = appendBagToSystemPrompt(agentContext.composeSystemPrompt(tools, effectivePurpose), resolvedBag)
        const composedPrompt = asideDrafts
          ? { stable: withBag.stable, volatile: [withBag.volatile, asideDrafts].filter(Boolean).join("\n\n") }
          : withBag

        let modelHistory = agentContext.messages
        if (subagentKickoffBrief) {
          modelHistory = [
            {
              role: "user" as const,
              content: `Hand-off brief — "${subagentKickoffBrief.title}":\n\n${subagentKickoffBrief.brief}`,
            },
            ...modelHistory,
          ]
        } else if (effectivePurpose.kind === "onboarding_greeting") {
          modelHistory = [{ role: "user" as const, content: ONBOARDING_GREETING_OPENER }, ...modelHistory]
        }

        const turnRequest: TurnRequest = {
          delivery: TurnDeliveries.PLAINTEXT,
          model,
          modelString: turnModel.model,
          costContext: {
            workspaceId,
            userId: agentContext.invokingUserId,
            sessionId: session.id,
            origin: agentContext.invokingUserId ? "user" : "system",
          },
          systemPrompt: composedPrompt.stable,
          volatileSystemPrompt: composedPrompt.volatile,
          messages: modelHistory,
          initialContext,
          tools,
          openingCalls:
            effectivePurpose.kind === "follow_up" || effectivePurpose.kind === "subagent_kickoff"
              ? undefined
              : messageLinkCalls(agentContext.triggerMessage, tools),
          maxTokens: persona.maxTokens,
          temperature: persona.temperature,
          allowNoMessageOutput: turnFlags.allowNoMessageOutput,
          toolGuardian: new ToolGuardianService(
            {
              ai,
              configResolver: this.deps.configResolver,
              residency: this.deps.aiResidency,
              availability: this.deps.decisionsAvailability,
            },
            {
              workspaceId,
              streamId: session.streamId,
              personaId: persona.id,
              sessionId: session.id,
              invokingUserId: agentContext.invokingUserId,
              costContext: {
                workspaceId,
                userId: agentContext.invokingUserId,
                sessionId: session.id,
                origin: agentContext.invokingUserId ? "user" : "system",
              },
            }
          ),
          validateFinalResponse: isSupersedeRerun
            ? buildSupersedeResponseValidator({
                ai,
                sessionId: session.id,
                rerunContext,
                costContext: {
                  workspaceId,
                  userId: agentContext.invokingUserId,
                  sessionId: session.id,
                  origin: agentContext.invokingUserId ? "user" : "system",
                },
              })
            : undefined,
          telemetry: {
            functionId: "agent-loop",
            metadata: {
              model_id: parsed.modelId,
              model_provider: parsed.modelProvider,
              model_name: parsed.modelName,
              model_escalated: turnModel.escalated,
              personaId: persona.id,
              get subjectRefs() {
                return disclosedStreamRefs()
              },
            },
          },
        }

        const sessionAbortController = sessionAbortRegistry.register(session.id, {
          workspaceId,
          streamId: sessionStreamId,
        })

        const turnSink: TurnSink = {
          commitMessage: doSendMessage,
          repairMessageContent: (content) =>
            repairMessageReferences(content, workspaceId, async (scopedWorkspaceId, messageIds) => {
              const messages = await MessageRepository.findByIdsInStreams(
                db,
                scopedWorkspaceId,
                messageIds,
                agentContext.accessibleStreamIds ? [...agentContext.accessibleStreamIds] : [sessionStreamId]
              )
              return new Map(
                [...messages.values()].map((message) => [
                  message.id,
                  { messageId: message.id, streamId: message.streamId },
                ])
              )
            }),
          observers: [createSessionTraceProjector(trace), digestCollector],
          shouldAbort: async () => {
            const latestSession = await AgentSessionRepository.findById(db, workspaceId, session.id)
            if (!latestSession) return "session missing"
            if (latestSession.status === AgentSessionStatuses.RUNNING) return null
            if (latestSession.status === AgentSessionStatuses.DELETED) return "session deleted"
            if (latestSession.status === AgentSessionStatuses.SUPERSEDED) return "session superseded"
            return null
          },
          toolSignalProvider: () => sessionAbortController.signal,
          runAbortSignal: sessionAbortController.signal,
          newMessages: {
            check: async (checkStreamId, sinceSequence, excludeAuthorId) => {
              const events = await StreamEventRepository.list(db, workspaceId, checkStreamId, {
                types: ["message_created", "message_edited", "message_deleted"],
                afterSequence: sinceSequence,
                limit: 50,
              })

              const filteredEvents = events.filter((event) => event.actorId !== excludeAuthorId)
              if (filteredEvents.length === 0) return []

              const changedMessageIds = filteredEvents
                .map((event) => (event.payload as { messageId?: string }).messageId)
                .filter((messageId): messageId is string => typeof messageId === "string")

              const messagesById = await MessageRepository.findByIds(db, workspaceId, changedMessageIds)

              const userIds = [
                ...new Set(
                  filteredEvents
                    .filter((event) => event.actorType === "user" && event.actorId)
                    .map((event) => event.actorId!)
                ),
              ]
              const personaIds = [
                ...new Set(
                  filteredEvents
                    .filter((event) => event.actorType === "persona" && event.actorId)
                    .map((event) => event.actorId!)
                ),
              ]

              const [members, personas] = await Promise.all([
                userIds.length > 0 ? UserRepository.findByIds(db, workspaceId, userIds) : Promise.resolve([]),
                personaIds.length > 0 ? PersonaRepository.findByIds(db, workspaceId, personaIds) : Promise.resolve([]),
              ])

              const names = new Map<string, string>()
              for (const m of members) names.set(m.id, m.name)
              for (const p of personas) names.set(p.id, p.name)

              return filteredEvents.flatMap<NewMessageInfo>((event) => {
                const eventPayload = event.payload as { messageId?: string }
                const eventMessageId = eventPayload.messageId
                if (!eventMessageId) return []

                const message = messagesById.get(eventMessageId)
                const authorId = event.actorId ?? message?.authorId ?? "system"
                const authorType = event.actorType ?? message?.authorType ?? AuthorTypes.SYSTEM
                const authorName = names.get(authorId) ?? (authorType === AuthorTypes.SYSTEM ? "System" : "Unknown")

                if (event.eventType === "message_created") {
                  if (!message) return []
                  return [
                    {
                      sequence: event.sequence,
                      messageId: message.id,
                      changeType: "message_created" as const,
                      content: message.contentMarkdown,
                      authorId,
                      authorName,
                      authorType,
                      createdAt: event.createdAt.toISOString(),
                    },
                  ]
                }

                if (event.eventType === "message_edited") {
                  return [
                    {
                      sequence: event.sequence,
                      messageId: eventMessageId,
                      changeType: "message_edited" as const,
                      content: message?.contentMarkdown
                        ? `[Message edited]\\n${message.contentMarkdown}`
                        : "[Message edited]",
                      authorId,
                      authorName,
                      authorType,
                      createdAt: event.createdAt.toISOString(),
                    },
                  ]
                }

                return [
                  {
                    sequence: event.sequence,
                    messageId: eventMessageId,
                    changeType: "message_deleted" as const,
                    content: "[Message deleted]",
                    authorId,
                    authorName,
                    authorType,
                    createdAt: event.createdAt.toISOString(),
                  },
                ]
              })
            },
            updateSequence: async (updateSessionId, sequence) => {
              await AgentSessionRepository.updateLastSeenSequence(db, workspaceId, updateSessionId, sequence)
            },
            awaitAttachments: async (messageIds) => {
              const attachmentsByMessage = await AttachmentRepository.findByMessageIds(db, workspaceId, messageIds)
              const allAttachmentIds: string[] = []
              for (const attachments of attachmentsByMessage.values()) {
                for (const a of attachments) allAttachmentIds.push(a.id)
              }
              if (allAttachmentIds.length > 0) {
                await awaitAttachmentProcessing(db, workspaceId, allAttachmentIds)
              }
            },
            streamId: targetStreamId,
            sessionId: session.id,
            personaId: persona.id,
            lastProcessedSequence: session.lastSeenSequence ?? initialSequence,
          },
        }

        try {
          await withTransaction(db, (tx) =>
            (this.deps.assertInitiatorWritable ?? assertStreamWritable)(tx, {
              workspaceId,
              streamId: targetStreamId,
              principal: { kind: "user", userId: input.initiatingUserId },
            })
          )
          const loopResult = await this.turnDriver.runTurn(turnRequest, turnSink)
          const retainedMessageIds =
            isSupersedeRerun && loopResult.sentMessageIds.length === 0
              ? [...supersededMessagePlan.messageIds]
              : loopResult.sentMessageIds

          if (isSupersedeRerun && loopResult.sentMessageIds.length === 0) {
            logger.info(
              {
                sessionId: session.id,
                supersedesSessionId,
                retainedMessageCount: retainedMessageIds.length,
                reason: loopResult.noMessageReason,
              },
              "Supersede rerun kept previous session messages unchanged"
            )
          }

          if (isSupersedeRerun && loopResult.responseValidationFailed) {
            await AgentSessionRepository.markResponseValidationFailed(db, workspaceId, session.id)
          }

          if (supersededMessagePlan) {
            await this.reconcileSupersededMessages({
              workspaceId,
              streamId: targetStreamId,
              initiatingUserId: input.initiatingUserId,
              personaId: persona.id,
              sessionId: session.id,
              supersedesSessionId,
              supersededMessageIds: supersededMessagePlan.messageIds,
              retainedMessageIds,
              deleteMessage,
            })
          }

          if (resolvedBag) {
            await persistSnapshot(pool, workspaceId, resolvedBag.bagId, resolvedBag.nextSnapshot)
          }

          await this.persistTurnDigest({
            ai,
            digestCollector,
            trace,
            sessionId: session.id,
            workspaceId,
            subjectRefs: disclosedStreamRefs(),
            invokingUserId: agentContext.invokingUserId,
            pool,
            browseContext: agentContext,
            replyText: loopResult.sentContents.at(-1),
          })

          return {
            messagesSent: loopResult.messagesSent,
            sentMessageIds: retainedMessageIds,
            lastSeenSequence: loopResult.lastProcessedSequence,
          }
        } finally {
          sessionAbortRegistry.unregister(session.id)
        }
      }
    )

    return finalizeSessionResult(result)
  }

  private async persistTurnDigest(params: {
    ai: AI
    digestCollector: TurnDigestCollector
    trace: SessionTrace
    sessionId: string
    workspaceId: string
    subjectRefs: ReadonlyArray<{ type: string; id: string }>
    invokingUserId: string | undefined
    pool: Querier
    browseContext: Pick<AgentContext, "memoAudienceBrowses" | "memoBrowseAudience">
    replyText: string | undefined
  }): Promise<void> {
    const {
      ai,
      digestCollector,
      trace,
      sessionId,
      workspaceId,
      subjectRefs,
      invokingUserId,
      pool,
      browseContext,
      replyText,
    } = params
    if (!digestCollector.hasToolWork) return

    try {
      const digest = await generateTurnDigest({
        ai,
        model: ai.getLanguageModel(TURN_DIGEST_MODEL_ID),
        modelString: TURN_DIGEST_MODEL_ID,
        records: digestCollector.records,
        replyText,
        telemetry: {
          functionId: "turn-digest",
          metadata: {
            model_id: TURN_DIGEST_MODEL_ID,
            session_id: sessionId,
            subjectRefs,
          },
        },
        context: {
          workspaceId,
          userId: invokingUserId,
          sessionId,
          origin: invokingUserId ? "user" : "system",
        },
      })
      if (!digest) return

      const step = await trace.startStep({
        stepType: AgentStepTypes.TURN_DIGEST,
        content: JSON.stringify({
          ...digest,
          audienceBrowses: await writesRequireBrowse(pool, workspaceId, browseContext),
        }),
      })
      await step.complete({})
    } catch (err) {
      logger.warn({ err, sessionId }, "Turn digest generation failed; completing the turn without one")
    }
  }

  private async loadSupersededMessagePlan(
    db: Querier,
    params: {
      workspaceId: string
      supersedesSessionId?: string
      streamId: string
      personaId: string
      triggerMessageId: string
    }
  ): Promise<SupersededMessagePlan | null> {
    const { workspaceId, supersedesSessionId, streamId, personaId, triggerMessageId } = params
    if (!supersedesSessionId) return null

    const supersededSession = await AgentSessionRepository.findById(db, workspaceId, supersedesSessionId)
    if (!supersededSession) {
      logger.warn({ supersedesSessionId }, "Superseded session was not found; skipping reconciliation")
      return null
    }

    if (
      supersededSession.streamId !== streamId ||
      supersededSession.personaId !== personaId ||
      supersededSession.triggerMessageId !== triggerMessageId
    ) {
      logger.warn(
        {
          supersedesSessionId,
          expected: { streamId, personaId, triggerMessageId },
          actual: {
            streamId: supersededSession.streamId,
            personaId: supersededSession.personaId,
            triggerMessageId: supersededSession.triggerMessageId,
          },
        },
        "Superseded session mismatch; skipping reconciliation"
      )
      return null
    }

    const eventMessageIds = await StreamEventRepository.listMessageIdsBySession(
      db,
      workspaceId,
      streamId,
      supersededSession.id
    )
    const candidateMessageIds = dedupeMessageIds([...eventMessageIds, ...supersededSession.sentMessageIds])
    if (candidateMessageIds.length === 0) {
      return { messageIds: [], nextIndex: 0, supersededSession }
    }

    const messagesById = await MessageRepository.findByIds(db, workspaceId, candidateMessageIds)
    const reusableMessageIds = candidateMessageIds.filter((id) => {
      const message = messagesById.get(id)
      if (!message || message.deletedAt) return false
      return (
        message.streamId === streamId && message.authorType === AuthorTypes.PERSONA && message.authorId === personaId
      )
    })

    return { messageIds: reusableMessageIds, nextIndex: 0, supersededSession }
  }

  private async reconcileSupersededMessages(params: {
    workspaceId: string
    streamId: string
    initiatingUserId: string
    personaId: string
    sessionId: string
    supersedesSessionId?: string
    supersededMessageIds: string[]
    retainedMessageIds: string[]
    deleteMessage: PersonaAgentDeps["deleteMessage"]
  }): Promise<void> {
    const {
      workspaceId,
      streamId,
      initiatingUserId,
      personaId,
      sessionId,
      supersedesSessionId,
      supersededMessageIds,
      retainedMessageIds,
      deleteMessage,
    } = params

    const retained = new Set(retainedMessageIds)
    const staleMessageIds = supersededMessageIds.filter((id) => !retained.has(id))
    for (const messageId of staleMessageIds) {
      try {
        await deleteMessage({
          initiatingUserId,
          workspaceId,
          streamId,
          messageId,
          actorId: personaId,
        })
      } catch (err) {
        logger.error(
          { err, sessionId, supersedesSessionId, messageId },
          "Failed deleting stale superseded message during reconciliation"
        )
      }
    }
  }
}

const RESEARCH_CONTEXT_MESSAGE_COUNT = 6
const RESEARCH_CONTEXT_MESSAGE_CHARS = 300

function formatConversationContext(
  history: Array<{ authorId: string; contentMarkdown: string }>,
  authorNames: Map<string, string>
): string | undefined {
  const recent = history.slice(-RESEARCH_CONTEXT_MESSAGE_COUNT)
  const lines: string[] = []
  for (const message of recent) {
    const text = message.contentMarkdown.trim()
    if (!text) continue
    const author = authorNames.get(message.authorId) ?? "Unknown"
    lines.push(`${author}: ${truncateCodePoints(text, RESEARCH_CONTEXT_MESSAGE_CHARS, "…")}`)
  }
  return lines.length > 0 ? lines.join("\n") : undefined
}

function dedupeMessageIds(ids: string[]): string[] {
  const seen = new Set<string>()
  const deduped: string[] = []
  for (const id of ids) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    deduped.push(id)
  }
  return deduped
}

function toTraceRerunContext(rerunContext?: AgentSessionRerunContext): Record<string, unknown> | undefined {
  if (!rerunContext) return undefined
  return {
    cause: rerunContext.cause,
    editedMessageId: rerunContext.editedMessageId,
    editedMessageBefore: rerunContext.editedMessageBefore ?? null,
    editedMessageAfter: rerunContext.editedMessageAfter ?? null,
    editedMessageRevision: rerunContext.editedMessageRevision ?? null,
  }
}

const SupersedeResponseValidationSchema = z.object({
  verdict: z.enum(["accept", "revise"]),
  reason: z.string().min(1).max(280),
})

function buildSupersedeResponseValidator(params: {
  ai: AI
  sessionId: string
  rerunContext?: AgentSessionRerunContext
  costContext: CostContext
}): (content: string) => Promise<string | null> {
  const { ai, sessionId, rerunContext, costContext } = params
  const editedBefore = rerunContext?.editedMessageBefore ?? null
  const editedAfter = rerunContext?.editedMessageAfter ?? null

  return async (content: string): Promise<string | null> => {
    const candidate = content.trim()
    if (candidate.length === 0) {
      return "Your response is empty. Provide a direct, useful answer to the edited request."
    }

    try {
      const { value } = await ai.generateObject({
        model: SUPERSEDE_RESPONSE_VALIDATOR_MODEL_ID,
        schema: SupersedeResponseValidationSchema,
        telemetry: {
          functionId: "agent-rerun-response-validation",
          metadata: {
            session_id: sessionId,
            rerun_cause: rerunContext?.cause ?? "unknown",
          },
        },
        context: costContext,
        maxTokens: SUPERSEDE_RESPONSE_VALIDATOR_MAX_TOKENS,
        temperature: SUPERSEDE_RESPONSE_VALIDATOR_TEMPERATURE,
        messages: [
          {
            role: "system",
            content:
              "You are validating whether an assistant response is acceptable for a supersede rerun in a chat agent.\n" +
              "Decide if the candidate response should be accepted as the final answer to the edited request.\n" +
              "Return JSON only via schema.\n" +
              "Use verdict='accept' when the response directly and helpfully addresses the edited user request.\n" +
              "Use verdict='revise' when the response does not adequately answer the edited request (for example only meta discussion, only reconfirmation, or insufficiently actionable output).",
          },
          {
            role: "user",
            content: JSON.stringify({
              rerunCause: rerunContext?.cause ?? null,
              editedMessageBefore: editedBefore,
              editedMessageAfter: editedAfter,
              candidateResponse: truncateCodePoints(candidate, 4000, "..."),
            }),
          },
        ],
      })

      return value.verdict === "revise" ? value.reason : null
    } catch (err) {
      logger.warn({ err, sessionId }, "Supersede response validation failed; skipping validation gate")
      return null
    }
  }
}
