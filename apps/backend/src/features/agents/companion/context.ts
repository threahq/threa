import {
  audienceBrowses,
  formatRecalledMemosBlock,
  type MemoAudience,
  type PreparedRecall,
  type RecalledMemo,
} from "@threahq/memory"
import { threaMemoryQueries } from "../../memos"
import type { Pool } from "pg"
import type { ModelMessage } from "ai"
import type { AgentTool } from "@threahq/agent-runtime"
import type { DeviceContext, UserPreferences } from "@threahq/types"
import { AgentToolNames, AuthorTypes, StreamTypes } from "@threahq/types"
import type { UserPreferencesService } from "../../user-preferences"
import { UserDeviceContextRepository } from "../../device-context"
import { MessageRepository, SharedMessageRepository, collectSharedMessageIds, type Message } from "../../messaging"
import { UserRepository, type PeopleViewer, type User } from "../../workspaces"
import type { Persona } from "../persona-repository"
import { PersonaAttachmentRepository, type PersonaAttachmentContentItem } from "../persona-attachment-repository"
import { resolveActorNames } from "../actor-names"
import { AttachmentRepository } from "../../attachments"
import {
  StreamRepository,
  StreamBriefRepository,
  resolveBriefStreamId,
  isRoomShared,
  type Stream,
  type StreamBrief,
} from "../../streams"
import { findMemoryModeStream, isMemoryAutomationOn } from "@threahq/record"
import { awaitAttachmentProcessing } from "../../attachments"
import { awaitLinkPreviewProcessing } from "../../link-previews"
import { buildStreamContext, type BuildStreamContextOptions, type StreamContext } from "../context-builder"
import type { ContextWindowPolicy } from "../context-window-policy"
import type { ConversationSummaryService } from "../conversation-summary-service"
import { buildSystemPrompt, type SplitSystemPrompt } from "./prompt/system-prompt"
import type { SelfKnowledge } from "./prompt/how-i-work"
import { resolvePersonaStyleSlots } from "./config"
import { loadTurnDigestPromptBlock } from "./turn-digests"
import { loadEpisodeSummaryPromptBlock } from "./episode-summaries"
import { loadConversationHighlight } from "./conversation-highlight"
import { loadCrossSurfaceStitch, formatSpawnedFromContext, type CrossSurfaceStitch } from "./cross-surface-stitch"
import { formatMessagesWithTemporal } from "./prompt/message-format"
import { resolveQuoteReplies, renderMessageWithQuoteContext, DEFAULT_MAX_QUOTE_DEPTH } from "../quote-resolver"
import {
  computeAgentAccessSpec,
  memoAudienceForSpec,
  resolveMemoViewer,
  resolvePeopleViewer,
  type AgentAccessSpec,
} from "../researcher/access-spec"
import type { TurnPurpose } from "../turn-purpose"
import { SearchRepository } from "../../search"
import { logger } from "../../../lib/logger"
import { escapeXmlAttr } from "@threahq/backend-common"

export interface ContextDeps {
  db: Pool
  userPreferencesService: UserPreferencesService
  conversationSummaryService: ConversationSummaryService
  preparedRecall: PreparedRecall
}

export interface ContextParams {
  workspaceId: string
  streamId: string
  stream: Stream
  messageId: string
  persona: Persona
  purpose: TurnPurpose
  policy: ContextWindowPolicy
  currentTime?: Date
  followUp?: { note: string; scheduledFor: Date }
  subagentBrief?: { title: string }
  invokingUserOverride?: string
  subagentModel?: string
  docScope?: BuildStreamContextOptions["docScope"]
}

export interface AgentContext {
  composeSystemPrompt: (tools: AgentTool[], purpose: TurnPurpose) => SplitSystemPrompt
  messages: ModelMessage[]
  triggerMessage: Message | null
  invokingUserId: string | undefined
  invokingWorkosUserId: string | undefined
  preferences: UserPreferences | undefined
  authorNames: Map<string, string>
  streamContext: StreamContext
  accessibleStreamIds: Set<string> | null
  memoViewerUserId: string | undefined
  memoAudience: MemoAudience | undefined
  memoAudienceBrowses: boolean
  memoBrowseAudience: MemoAudience
  peopleViewer: PeopleViewer | undefined
  roomShared: boolean
  streamBrief: StreamBrief | null
  recalledMemos: RecalledMemo[]
  carriedSourceStreamIds: string[]
  contextStreamIds: string[]
}

async function resolveScratchpadCustomPrompt(
  db: Pool,
  stream: Stream,
  preferences: UserPreferences | undefined
): Promise<string | null> {
  const customPrompt = preferences?.scratchpadCustomPrompt?.trim()
  if (!customPrompt) {
    return null
  }

  if (stream.type === StreamTypes.SCRATCHPAD) {
    return customPrompt
  }

  if (stream.type !== StreamTypes.THREAD || !stream.rootStreamId) {
    return null
  }

  const rootStream = await StreamRepository.findById(db, stream.workspaceId, stream.rootStreamId)
  return rootStream?.type === StreamTypes.SCRATCHPAD ? customPrompt : null
}

export async function buildAgentContext(deps: ContextDeps, params: ContextParams): Promise<AgentContext> {
  const { db, userPreferencesService, conversationSummaryService, preparedRecall } = deps
  const {
    workspaceId,
    stream,
    messageId,
    persona,
    purpose,
    policy,
    currentTime,
    followUp,
    subagentBrief,
    invokingUserOverride,
    subagentModel,
    docScope,
  } = params

  const triggerMessage = await MessageRepository.findById(db, workspaceId, messageId)
  const invokingUserId =
    triggerMessage?.authorType === AuthorTypes.USER ? triggerMessage.authorId : invokingUserOverride

  let preferences: UserPreferences | undefined
  let invokingUser: User | null = null
  let deviceContext: DeviceContext | null = null
  if (invokingUserId) {
    ;[preferences, invokingUser] = await Promise.all([
      userPreferencesService.getPreferences(workspaceId, invokingUserId),
      UserRepository.findById(db, workspaceId, invokingUserId),
    ])
    if (preferences?.shareDeviceWithAgents) {
      deviceContext = await UserDeviceContextRepository.find(db, workspaceId, invokingUserId)
    }
  }

  const linkPreviewProcessing = triggerMessage
    ? awaitLinkPreviewProcessing(db, workspaceId, [triggerMessage])
    : Promise.resolve()

  if (triggerMessage) {
    const triggerAttachments = await AttachmentRepository.findByMessageId(db, workspaceId, messageId)
    const attachmentIds = triggerAttachments.map((a) => a.id)
    if (attachmentIds.length > 0) {
      logger.info(
        { messageId, attachmentCount: attachmentIds.length },
        "Awaiting attachment processing for trigger message"
      )
      const awaitResult = await awaitAttachmentProcessing(db, workspaceId, attachmentIds)
      logger.info(
        {
          messageId,
          completedCount: awaitResult.completedIds.length,
          failedCount: awaitResult.failedOrTimedOutIds.length,
        },
        "Attachment processing await completed"
      )
    }
  }

  await linkPreviewProcessing

  let accessibleStreamIds: Set<string> | null = null
  let memoViewerUserId: string | undefined
  let memoAudience: MemoAudience | undefined
  let accessType: AgentAccessSpec["type"] | null = null
  let peopleViewer: PeopleViewer | undefined
  if (invokingUserId) {
    const accessSpec = await computeAgentAccessSpec(db, { stream, invokingUserId })
    const ids = await SearchRepository.getAccessibleStreamsForAgent(db, accessSpec, workspaceId)
    accessibleStreamIds = new Set(ids)
    memoViewerUserId = resolveMemoViewer(accessSpec)
    memoAudience = memoAudienceForSpec(accessSpec)
    accessType = accessSpec.type
    peopleViewer = resolvePeopleViewer(accessSpec, stream.id)
  }
  const memoBrowseAudience: MemoAudience = memoAudience ?? {
    kind: "room",
    roomStreamId: stream.rootStreamId ?? stream.id,
  }
  const memoAudienceBrowses = await audienceBrowses(db, threaMemoryQueries, workspaceId, memoBrowseAudience)
  const memoryModeStream = await findMemoryModeStream(db, workspaceId, stream.id)
  const selfKnowledge: SelfKnowledge =
    stream.e2eEnabled === true
      ? { sealed: true }
      : {
          sealed: false,
          access: accessType,
          memoryCapture: isMemoryAutomationOn(memoryModeStream) ? "on" : "off",
          subagentModel: subagentModel ?? null,
        }

  const [streamContext, { memos: recalled }] = await Promise.all([
    buildStreamContext(db, stream, {
      preferences,
      deviceTimezone: invokingUser?.timezone ?? undefined,
      currentTime,
      maxMessages: policy.maxMessages,
      maxChars: policy.maxChars,
      triggerMessageId: messageId,
      includeAttachments: true,
      includeLinkPreviews: true,
      docScope,
      openDocIds: deviceContext?.openDocIds,
    }),
    invokingUserId && accessibleStreamIds && memoAudience && triggerMessage
      ? preparedRecall.recall({
          workspaceId,
          invokingUserId,
          surface: "companion",
          query: triggerMessage.contentMarkdown,
          accessibleStreamIds,
          memoViewerUserId,
          memoAudience,
          asker:
            invokingUser && preferences
              ? {
                  name: invokingUser.name,
                  askedAt: currentTime ?? new Date(),
                  timezone: invokingUser.timezone ?? preferences.timezone,
                }
              : undefined,
        })
      : Promise.resolve({ memos: [] }),
  ])

  const windowPostedAt = new Map(streamContext.conversationHistory.map((m) => [m.id, m.createdAt.getTime()]))
  const recalledMemos = recalled.filter((memo) => {
    const newestSourceAt = memo.latestSourceAt?.getTime() ?? 0
    return !memo.sourceMessageIds.some((id) => (windowPostedAt.get(id) ?? -1) >= newestSourceAt)
  })

  const streamScopedMessages = streamContext.conversationHistory.filter((m) => m.streamId === stream.id)
  const rollingConversationSummary = await conversationSummaryService.updateForContext({
    db,
    workspaceId,
    streamId: stream.id,
    personaId: persona.id,
    keptMessages: streamScopedMessages,
  })

  const previousSessions = await loadEpisodeSummaryPromptBlock(db, {
    workspaceId,
    streamId: stream.id,
    personaId: persona.id,
    accessibleStreamIds,
    memoAudienceBrowses,
  })

  const streamBrief = await StreamBriefRepository.findByStreamId(db, workspaceId, resolveBriefStreamId(stream))

  const roomShared = await isRoomShared(db, workspaceId, stream.id)
  const personaKnowledge: PersonaAttachmentContentItem[] =
    persona.managedBy === "system" || roomShared
      ? []
      : await PersonaAttachmentRepository.listForPersonaWithContent(db, workspaceId, persona.id)

  const conversationTopic = await loadConversationHighlight(db, {
    workspaceId,
    triggerMessageId: messageId,
    windowMessageIds: streamScopedMessages.map((m) => m.id),
  })

  let crossSurfaceStitch: CrossSurfaceStitch | null = null
  if (stream.type === StreamTypes.THREAD) {
    const windowChars = streamContext.conversationHistory.reduce((sum, m) => sum + m.contentMarkdown.length, 0)
    crossSurfaceStitch = await loadCrossSurfaceStitch(db, {
      workspaceId,
      thread: stream,
      maxChars: policy.maxChars - windowChars,
    })
  }

  const authorNames = new Map<string, string>()
  if (streamContext.participants) {
    for (const p of streamContext.participants) {
      authorNames.set(p.id, p.name)
    }
  }

  const unresolvedIds = new Set<string>()
  for (const m of streamContext.conversationHistory) {
    if (!authorNames.has(m.authorId)) unresolvedIds.add(m.authorId)
    for (const reactorIds of Object.values(m.reactions)) {
      for (const reactorId of reactorIds) {
        if (!authorNames.has(reactorId)) unresolvedIds.add(reactorId)
      }
    }
  }
  if (crossSurfaceStitch) {
    for (const m of crossSurfaceStitch.messages) {
      if (!authorNames.has(m.authorId)) unresolvedIds.add(m.authorId)
    }
  }
  const resolvedNames = await resolveActorNames(db, workspaceId, [...unresolvedIds])
  for (const [id, name] of resolvedNames) authorNames.set(id, name)

  let mentionerName: string | undefined
  if (purpose.kind === "mention" && triggerMessage?.authorType === AuthorTypes.USER) {
    mentionerName = invokingUser?.name ?? undefined
  }

  const quoteAccessibleStreamIds = accessibleStreamIds ?? new Set([stream.id])
  const {
    resolved: resolvedQuotes,
    authorNames: quotedAuthorNames,
    pinnedVersions: pinnedQuoteVersions,
  } = await resolveQuoteReplies(db, workspaceId, {
    seedMessages: streamContext.conversationHistory,
    accessibleStreamIds: quoteAccessibleStreamIds,
  })
  for (const [id, name] of quotedAuthorNames) {
    if (!authorNames.has(id)) authorNames.set(id, name)
  }
  const quotedStreamIds = new Set<string>()
  if (resolvedQuotes.size > 0) {
    streamContext.conversationHistory = streamContext.conversationHistory.map((m) => {
      const expanded = renderMessageWithQuoteContext(
        m,
        resolvedQuotes,
        authorNames,
        0,
        DEFAULT_MAX_QUOTE_DEPTH,
        pinnedQuoteVersions,
        quotedStreamIds
      )
      if (expanded === m.contentMarkdown) return m
      return { ...m, contentMarkdown: expanded }
    })
  }

  const sharedAccessibleStreamIds = accessibleStreamIds ?? new Set([stream.id])
  const sharedSourceStreamIds = new Set<string>()
  const seedMessageIds = new Set(streamContext.conversationHistory.map((m) => m.id))
  const sharedRefIds = new Set<string>()
  const collected = new Set<string>()
  for (const m of streamContext.conversationHistory) {
    collectSharedMessageIds(m.contentJson, collected)
  }
  for (const id of collected) {
    if (!seedMessageIds.has(id)) sharedRefIds.add(id)
  }

  if (sharedRefIds.size > 0) {
    const refIdArray = [...sharedRefIds]
    const [sourceCandidates, grants] = await Promise.all([
      MessageRepository.findByIds(db, workspaceId, refIdArray),
      SharedMessageRepository.listBySourceMessageIds(db, workspaceId, refIdArray),
    ])

    const grantTargetsBySource = new Map<string, Set<string>>()
    for (const g of grants) {
      let set = grantTargetsBySource.get(g.sourceMessageId)
      if (!set) {
        set = new Set()
        grantTargetsBySource.set(g.sourceMessageId, set)
      }
      set.add(g.targetStreamId)
    }

    const allowedSources = new Map<string, Message>()
    for (const id of refIdArray) {
      const source = sourceCandidates.get(id)
      if (!source || source.deletedAt) continue
      const sourceVisibleByMembership = sharedAccessibleStreamIds.has(source.streamId)
      const grantTargets = grantTargetsBySource.get(id)
      const sourceVisibleByGrant = !!grantTargets && [...grantTargets].some((t) => sharedAccessibleStreamIds.has(t))
      if (sourceVisibleByMembership || sourceVisibleByGrant) {
        allowedSources.set(id, source)
        sharedSourceStreamIds.add(source.streamId)
      } else {
        logger.debug(
          { sharedSourceId: id, reason: "not_accessible" },
          "Shared-message source skipped during agent context build"
        )
      }
    }

    const missingSourceAuthorIds = [
      ...new Set([...allowedSources.values()].filter((m) => !authorNames.has(m.authorId)).map((m) => m.authorId)),
    ]
    const sourceAuthorNames = await resolveActorNames(db, workspaceId, missingSourceAuthorIds)
    for (const [id, name] of sourceAuthorNames) authorNames.set(id, name)

    streamContext.conversationHistory = streamContext.conversationHistory.map((m) => {
      const ids = new Set<string>()
      collectSharedMessageIds(m.contentJson, ids)
      if (ids.size === 0) return m
      const blocks: string[] = []
      for (const id of ids) {
        const source = allowedSources.get(id)
        if (!source) continue
        const author = authorNames.get(source.authorId) ?? "Unknown"
        blocks.push(
          `<shared-message-source sourceMessageId="${escapeXmlAttr(source.id)}" author="${escapeXmlAttr(author)}" sourceStreamId="${escapeXmlAttr(source.streamId)}" createdAt="${source.createdAt.toISOString()}">\n${source.contentMarkdown}\n</shared-message-source>`
        )
      }
      if (blocks.length === 0) return m
      return { ...m, contentMarkdown: [m.contentMarkdown, ...blocks].join("\n\n") }
    })
  }

  const scratchpadCustomPrompt = await resolveScratchpadCustomPrompt(db, stream, preferences)

  const turnDigests = policy.carryDigests
    ? await loadTurnDigestPromptBlock(db, {
        workspaceId,
        streamId: stream.id,
        personaId: persona.id,
        accessibleStreamIds,
        memoAudienceBrowses,
      })
    : { text: null, sourceStreamIds: [] }
  const carriedSourceStreamIds = [...previousSessions.sourceStreamIds, ...turnDigests.sourceStreamIds]

  const spawnedFromContext =
    crossSurfaceStitch && crossSurfaceStitch.messages.length > 0
      ? formatSpawnedFromContext(crossSurfaceStitch, authorNames, streamContext.temporal)
      : null

  const recalledMemosBlock = formatRecalledMemosBlock(recalledMemos, streamContext.temporal?.timezone)

  const composeSystemPrompt = (tools: AgentTool[], effectivePurpose: TurnPurpose): SplitSystemPrompt => {
    const systemPrompt = buildSystemPrompt({
      persona,
      context: streamContext,
      scratchpadCustomPrompt,
      purpose: effectivePurpose,
      mentionerName,
      rollingConversationSummary,
      tools,
      conversationTopic,
      spawnedFromContext,
      followUp,
      subagentBrief,
      previousSessions: previousSessions.text,
      currentSettings: tools.some((tool) => tool.name === AgentToolNames.UPDATE_USER_SETTINGS)
        ? (preferences ?? null)
        : null,
      streamBrief: streamBrief?.content ?? null,
      styleSlots: resolvePersonaStyleSlots(persona),
      personaKnowledge,
      selfKnowledge,
      deviceContext,
    })
    const volatileTail = [turnDigests.text, recalledMemosBlock].filter((block) => block !== null)
    return volatileTail.length > 0
      ? { ...systemPrompt, volatile: [systemPrompt.volatile, ...volatileTail].join("\n\n") }
      : systemPrompt
  }

  const messages = formatMessagesWithTemporal(streamContext.conversationHistory, streamContext, persona.id, authorNames)

  const contextStreamIds = new Set<string>([
    ...streamContext.conversationHistory.map((m) => m.streamId),
    ...(streamContext.threadContext?.path ?? []).flatMap((entry) =>
      entry.anchorMessage ? [entry.anchorMessage.streamId] : []
    ),
    ...quotedStreamIds,
    ...sharedSourceStreamIds,
    ...(crossSurfaceStitch?.messages ?? []).map((m) => m.streamId),
    ...carriedSourceStreamIds,
    ...(streamBrief ? [resolveBriefStreamId(stream)] : []),
  ])

  return {
    composeSystemPrompt,
    messages,
    triggerMessage,
    invokingUserId,
    invokingWorkosUserId: invokingUser?.workosUserId ?? undefined,
    preferences,
    authorNames,
    streamContext,
    accessibleStreamIds,
    memoViewerUserId,
    memoAudience,
    memoAudienceBrowses,
    memoBrowseAudience,
    peopleViewer,
    roomShared,
    streamBrief,
    recalledMemos,
    carriedSourceStreamIds,
    contextStreamIds: [...contextStreamIds],
  }
}
