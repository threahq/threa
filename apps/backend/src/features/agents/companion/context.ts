import {
  audienceBrowses,
  formatRecalledMemosBlock,
  PREPARED_RECALL_CONVERSATION_MESSAGES,
  type MemoAudience,
  type PreparedRecall,
  type RecallConversation,
  type RecalledMemo,
} from "@threahq/memory"
import { threaMemoryQueries } from "../../memos"
import type { Pool } from "pg"
import type { ModelMessage } from "ai"
import type { AgentTool } from "@threahq/agent-runtime"
import type { DeviceContext, UserPreferences } from "@threahq/types"
import { AgentToolNames, AuthorTypes, ConversationStatuses, StreamTypes } from "@threahq/types"
import type { UserPreferencesService } from "../../user-preferences"
import { UserDeviceContextRepository } from "../../device-context"
import {
  MessageRepository,
  MessageWindows,
  SharedMessageRepository,
  collectSharedMessageIds,
  type Message,
} from "../../messaging"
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
import { CONTEXT_WINDOW_CANDIDATE_CEILING, DEFAULT_CONTEXT_WINDOW_CHARS } from "../context-window-policy"
import { buildSystemPrompt, type SplitSystemPrompt } from "./prompt/system-prompt"
import type { SelfKnowledge } from "./prompt/how-i-work"
import { resolvePersonaStyleSlots } from "./config"
import { loadConversationHighlight, resolveEligibleConversation } from "./conversation-highlight"
import { loadCrossSurfaceStitch, formatSpawnedFromContext, type CrossSurfaceStitch } from "./cross-surface-stitch"
import { buildConversationReplay } from "./conversation-replay"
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
  preparedRecall: PreparedRecall
}

export interface ContextParams {
  workspaceId: string
  streamId: string
  stream: Stream
  sessionStreamId: string
  messageId: string
  persona: Persona
  purpose: TurnPurpose
  currentTime?: Date
  followUp?: { note: string; scheduledFor: Date }
  subagentBrief?: { title: string }
  invokingUserOverride?: string
  subagentModel?: string
  docScope?: BuildStreamContextOptions["docScope"]
}

export interface AgentContext {
  composeSystemPrompt: (tools: AgentTool[], purpose: TurnPurpose) => SplitSystemPrompt
  replayedMessages: ModelMessage[]
  newInput: ModelMessage[]
  transcriptAfterSequence: bigint | null
  seenThroughSequence: bigint | null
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
  recalledSourceStreamIds: string[]
  recalledMemosSection: string | null
  carriedSourceStreamIds: string[]
  contextStreamIds: string[]
}

export async function resolveScratchpadCustomPrompt(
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

async function loadRecallConversation(
  db: Pool,
  stream: Stream,
  trigger: Message
): Promise<RecallConversation | undefined> {
  const triggerStream =
    trigger.streamId === stream.id ? stream : await StreamRepository.findById(db, stream.workspaceId, trigger.streamId)
  if (!triggerStream) return undefined
  const { opening, messages: recent } = await MessageWindows.before(
    db,
    triggerStream,
    trigger.sequence,
    PREPARED_RECALL_CONVERSATION_MESSAGES
  )
  const conversation = await resolveEligibleConversation(db, {
    workspaceId: stream.workspaceId,
    preferMessageId: trigger.id,
    windowMessageIds: recent.map((m) => m.id),
    isEligible: (c) => c.status !== ConversationStatuses.RESOLVED,
  })
  const earlier = [...(opening ? [opening] : []), ...recent.filter((m) => conversation?.messageIds.includes(m.id))]
  if (earlier.length === 0) return undefined
  const names = await resolveActorNames(
    db,
    stream.workspaceId,
    earlier.map((m) => m.authorId)
  )
  return {
    topic: conversation?.topicSummary ?? null,
    messages: earlier.map((m) => ({ author: names.get(m.authorId) ?? "Unknown", content: m.contentMarkdown })),
  }
}

export async function buildAgentContext(deps: ContextDeps, params: ContextParams): Promise<AgentContext> {
  const { db, userPreferencesService, preparedRecall } = deps
  const {
    workspaceId,
    stream,
    sessionStreamId,
    messageId,
    persona,
    purpose,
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
      maxMessages: CONTEXT_WINDOW_CANDIDATE_CEILING,
      maxChars: DEFAULT_CONTEXT_WINDOW_CHARS,
      triggerMessageId: messageId,
      includeAttachments: true,
      includeLinkPreviews: true,
      docScope,
      openDocIds: deviceContext?.openDocIds,
    }),
    invokingUserId && accessibleStreamIds && memoAudience && triggerMessage
      ? loadRecallConversation(db, stream, triggerMessage)
          .catch((error: unknown) => {
            logger.warn({ err: error, workspaceId }, "Prepared recall went without conversation context")
            return undefined
          })
          .then((conversation) =>
            preparedRecall.recall({
              workspaceId,
              invokingUserId,
              surface: "companion",
              query: triggerMessage.contentMarkdown,
              accessibleStreamIds,
              memoViewerUserId,
              memoAudience,
              conversation,
              asker:
                invokingUser && preferences
                  ? {
                      name: invokingUser.name,
                      askedAt: currentTime ?? new Date(),
                      timezone: invokingUser.timezone ?? preferences.timezone,
                    }
                  : undefined,
            })
          )
      : Promise.resolve({ memos: [] }),
  ])

  const windowPostedAt = new Map(streamContext.conversationHistory.map((m) => [m.id, m.createdAt.getTime()]))
  const recalledMemos = recalled.filter((memo) => {
    const newestSourceAt = memo.latestSourceAt?.getTime() ?? 0
    return !memo.sourceMessageIds.some((id) => (windowPostedAt.get(id) ?? -1) >= newestSourceAt)
  })

  const streamScopedMessages = streamContext.conversationHistory.filter((m) => m.streamId === stream.id)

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
      maxChars: DEFAULT_CONTEXT_WINDOW_CHARS - windowChars,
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
  const expandedSourceStreamIds = new Map<string, Set<string>>()
  const recordExpandedSource = (messageId: string, sourceStreamId: string) => {
    const ids = expandedSourceStreamIds.get(messageId) ?? new Set<string>()
    ids.add(sourceStreamId)
    expandedSourceStreamIds.set(messageId, ids)
  }
  if (resolvedQuotes.size > 0) {
    streamContext.conversationHistory = streamContext.conversationHistory.map((m) => {
      const rendered = new Set<string>()
      const expanded = renderMessageWithQuoteContext(
        m,
        resolvedQuotes,
        authorNames,
        0,
        DEFAULT_MAX_QUOTE_DEPTH,
        pinnedQuoteVersions,
        rendered
      )
      for (const id of rendered) {
        quotedStreamIds.add(id)
        recordExpandedSource(m.id, id)
      }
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
        recordExpandedSource(m.id, source.streamId)
        blocks.push(
          `<shared-message-source sourceMessageId="${escapeXmlAttr(source.id)}" author="${escapeXmlAttr(author)}" sourceStreamId="${escapeXmlAttr(source.streamId)}" createdAt="${source.createdAt.toISOString()}">\n${source.contentMarkdown}\n</shared-message-source>`
        )
      }
      if (blocks.length === 0) return m
      return { ...m, contentMarkdown: [m.contentMarkdown, ...blocks].join("\n\n") }
    })
  }

  const scratchpadCustomPrompt = await resolveScratchpadCustomPrompt(db, stream, preferences)

  const replay = await buildConversationReplay(db, {
    workspaceId,
    streamId: stream.id,
    sessionStreamId,
    personaId: persona.id,
    history: streamContext.conversationHistory,
    streamContext,
    authorNames,
    accessibleStreamIds,
    memoAudienceBrowses,
    expandedSourceStreamIds,
  })
  const carriedSourceStreamIds = replay.sourceStreamIds

  const spawnedFromContext =
    crossSurfaceStitch && crossSurfaceStitch.messages.length > 0
      ? formatSpawnedFromContext(crossSurfaceStitch, authorNames, streamContext.temporal)
      : null

  const recalledMemosBlock = formatRecalledMemosBlock(recalledMemos, streamContext.temporal?.timezone)
  const recalledSources = await MessageRepository.findStreamIdsByIds(
    db,
    workspaceId,
    recalledMemos.flatMap((memo) => memo.sourceMessageIds)
  )

  const composeSystemPrompt = (tools: AgentTool[], effectivePurpose: TurnPurpose): SplitSystemPrompt =>
    buildSystemPrompt({
      persona,
      context: streamContext,
      scratchpadCustomPrompt,
      purpose: effectivePurpose,
      mentionerName,
      tools,
      conversationTopic,
      spawnedFromContext,
      followUp,
      subagentBrief,
      currentSettings: tools.some((tool) => tool.name === AgentToolNames.UPDATE_USER_SETTINGS)
        ? (preferences ?? null)
        : null,
      streamBrief: streamBrief?.content ?? null,
      styleSlots: resolvePersonaStyleSlots(persona),
      personaKnowledge,
      selfKnowledge,
      deviceContext,
    })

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
    replayedMessages: replay.replayed,
    newInput: replay.newInput,
    transcriptAfterSequence: replay.afterSequence,
    seenThroughSequence: replay.seenThroughSequence,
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
    recalledSourceStreamIds: [...new Set(recalledSources.values())],
    recalledMemosSection: recalledMemosBlock?.trim() || null,
    carriedSourceStreamIds,
    contextStreamIds: [...contextStreamIds],
  }
}
