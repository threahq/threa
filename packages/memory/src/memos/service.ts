import type { Pool, PoolClient } from "pg"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import type { AnalyticsReporter } from "@threahq/backend-common"
import { withTransaction, withClient, type Querier } from "@threahq/backend-common"
import {
  findMemoryModeStream,
  isMemoryAutomationOn,
  RecordMessageRepository as MessageRepository,
  RecordStreamRepository as StreamRepository,
  RecordUserRepository as UserRepository,
  type RecordMessage as Message,
  type RecordStream as Stream,
} from "@threahq/record"
import type { CapturedMemo, MemoryHost, WritePrincipal as StreamWritePrincipal } from "../host"
import { ConversationRepository } from "../conversations/repository"
import type { EmbeddingServiceLike } from "./embedding-service"
import { MessageFormatter } from "../message-formatter"
import { MemoryOutboxRepository as OutboxRepository } from "../outbox"
import type { MemoAudience } from "./audience"
import { MemoRepository, type Memo } from "./repository"
import { publishSharedMemoChanges } from "./shared-changes"
import { MemoStreamStateRepository as StreamStateRepository } from "./stream-state-repository"
import { PendingItemRepository } from "./pending-item-repository"
import { classificationFingerprint } from "./classification-fingerprint"
import { selectConversationWindow, type ConversationWindow } from "./conversation-window"
import type { ConversationClassifier } from "./classifier"
import type { ConversationMemorizer } from "./memorizer"
import { memoId, opaqueToken } from "@threahq/backend-common"
import { logger } from "@threahq/backend-common"
import {
  MemoTypes,
  MemoStatuses,
  MemoScopes,
  StreamTypes,
  Visibilities,
  AuthorTypes,
  AuthoredByKinds,
  KnowledgeTypes,
  type KnowledgeType,
  type MemoScope,
} from "@threahq/types"
import {
  MEMO_GEM_CONFIDENCE_FLOOR,
  MEMO_MAX_FAILED_ATTEMPTS,
  MEMO_CONVERSATION_WINDOW_CHARS,
  MEMO_BATCH_CLAIM_SECONDS,
  MEMO_DEDUP_DISTANCE,
  MEMO_SUPERSEDE_DISTANCE,
  MEMO_REFLECTIVE_MAX_MEMOS,
  MEMO_REFLECTIVE_KNOWLEDGE_TYPE,
} from "./config"

const MEMORY_CONTEXT_LIMIT = 20
const MEMORY_CONTEXT_NEAREST_LIMIT = 10
const MEMORY_CONTEXT_EMBED_MAX_CHARS = 8000
const MIN_CONVERSATION_MESSAGES = 1

export const MEMO_CAPTURE_OUTCOME_EVENT = "memo_capture_outcome"

type CaptureOutcome = "memorized" | "not_worthy" | "low_confidence" | "unchanged" | "empty" | "failed"

export class ConversationMessagesChangedError extends Error {
  constructor(readonly conversationIds: string[]) {
    super(`Messages of conversation(s) ${conversationIds.join(", ")} changed before their memo save committed`)
    this.name = "ConversationMessagesChangedError"
  }
}

class ConversationDeferredInSaveError extends Error {
  constructor(readonly conversationId: string) {
    super(`Conversation ${conversationId} cites a memo a batch-mate's duplicate retired`)
    this.name = "ConversationDeferredInSaveError"
  }
}

function mostCommon(counts: Map<string, number>): string | undefined {
  let best: string | undefined
  let bestCount = 0
  for (const [key, count] of counts) {
    if (count > bestCount) {
      best = key
      bestCount = count
    }
  }
  return best
}

function localeToLanguageName(locale: string): string {
  const primary = locale.split(/[-_]/)[0]
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(primary) ?? locale
  } catch {
    return locale
  }
}

function resolveExtractedMemoScope(stream: Stream | null): { scope: MemoScope; scopeUserId: string | null } {
  if (
    stream &&
    (stream.type === StreamTypes.ASIDE ||
      (stream.type === StreamTypes.SCRATCHPAD && stream.visibility === Visibilities.PRIVATE))
  ) {
    return { scope: MemoScopes.USER, scopeUserId: stream.createdBy }
  }
  return { scope: MemoScopes.WORKSPACE, scopeUserId: null }
}

function memorizerAudience(memoScope: {
  scope: MemoScope
  scopeUserId: string | null
  rootStreamId: string
}): MemoAudience {
  return memoScope.scope === MemoScopes.USER && memoScope.scopeUserId
    ? { kind: "users", userIds: [memoScope.scopeUserId] }
    : { kind: "room", roomStreamId: memoScope.rootStreamId }
}

export async function resolveMemoScopeForStreamId(
  db: Querier,
  workspaceId: string,
  streamId: string
): Promise<{ scope: MemoScope; scopeUserId: string | null; rootStreamId: string }> {
  const stream = await StreamRepository.findById(db, workspaceId, streamId)
  const root = stream?.rootStreamId ? await StreamRepository.findById(db, workspaceId, stream.rootStreamId) : stream
  return { ...resolveExtractedMemoScope(root), rootStreamId: root?.id ?? streamId }
}

export interface ProcessResult {
  processed: number
  memosCreated: number
}

interface MemoToCreate {
  id: string
  workspaceId: string
  memoType: import("@threahq/types").MemoType
  sourceMessageId?: string
  sourceConversationId?: string
  title: string
  abstract: string
  keyPoints: string[]
  sourceMessageIds: string[]
  participantIds: string[]
  knowledgeType: import("@threahq/types").KnowledgeType
  tags: string[]
  status: import("@threahq/types").MemoStatus
  embedding: number[]
  scope: import("@threahq/types").MemoScope
  scopeUserId: string | null
  sharedRootStreamId?: string
  parentMemoId?: string
  supersedesMemoIds?: string[]
  sourceStreamIds?: string[]
  requiresBrowse?: boolean
  ownerUserId?: string | null
  dueAt?: Date | null
  replacesMemoIds?: string[]
}

function inheritedReach(
  retired: readonly Memo[],
  streamId: string
): Pick<MemoToCreate, "sourceStreamIds" | "requiresBrowse"> {
  const hasSources = (memo: Memo) => (memo.sourceStreamIds?.length ?? 0) > 0
  const isAgent = (memo: Memo) => memo.authoredByKind === AuthoredByKinds.AGENT
  if (!retired.some((memo) => isAgent(memo) || hasSources(memo))) return {}
  return {
    sourceStreamIds: [...new Set([streamId, ...retired.flatMap((memo) => memo.sourceStreamIds ?? [])])],
    requiresBrowse: retired.some((memo) => memo.requiresBrowse || (isAgent(memo) && !hasSources(memo))),
  }
}

function toCapturedMemo(memo: MemoToCreate, conversationId: string): CapturedMemo {
  return {
    memoId: memo.id,
    title: memo.title,
    abstract: memo.abstract,
    knowledgeType: memo.knowledgeType,
    sourceMessageIds: memo.sourceMessageIds,
    conversationId,
    ownerUserId: memo.ownerUserId ?? null,
    dueAt: memo.dueAt ?? null,
    replacesMemoIds: memo.replacesMemoIds ?? [],
  }
}

export interface SaveMemoParams {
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
  knowledgeType: KnowledgeType
  sourceMessageIds: string[]
  invokingUserId?: string | null
  scope?: MemoScope
}

export type SaveMemoResult =
  | { ok: true; memoId: string; title: string; deduped: boolean; scope: MemoScope }
  | { ok: false; reason: "no_source_messages" }

export interface CaptureSessionReflectionParams {
  workspaceId: string
  streamId: string
  sessionId: string
  digest: string
  anchorMessageId: string
  participantIds: string[]
  citedStreamIds: string[]
  citedMessageIds: string[]
  requiresBrowse: boolean
  authorTimezone?: string
}

export interface CaptureSessionReflectionResult {
  classified: boolean
  captured: number
  deduped: number
}

export interface MemoServiceLike {
  processBatch(workspaceId: string, streamId: string): Promise<ProcessResult>
  saveMemo(params: SaveMemoParams): Promise<SaveMemoResult>
  saveMemoGenerated(principal: StreamWritePrincipal, params: SaveMemoParams): Promise<SaveMemoResult>
  captureSessionReflection(params: CaptureSessionReflectionParams): Promise<CaptureSessionReflectionResult>
}

export interface MemoServiceConfig {
  pool: Pool
  classifier: ConversationClassifier
  memorizer: ConversationMemorizer
  embeddingService: EmbeddingServiceLike
  messageFormatter: MessageFormatter
  host: MemoryHost
  analyticsReporter: AnalyticsReporter
  now?: () => Date
}

export class MemoService implements MemoServiceLike {
  private pool: Pool
  private classifier: ConversationClassifier
  private memorizer: ConversationMemorizer
  private embeddingService: EmbeddingServiceLike
  private messageFormatter: MessageFormatter
  private host: MemoryHost
  private analyticsReporter: AnalyticsReporter
  private now: () => Date

  constructor(config: MemoServiceConfig) {
    this.pool = config.pool
    this.classifier = config.classifier
    this.memorizer = config.memorizer
    this.embeddingService = config.embeddingService
    this.messageFormatter = config.messageFormatter
    this.host = config.host
    this.analyticsReporter = config.analyticsReporter
    this.now = config.now ?? (() => new Date())
  }

  private recordCaptureOutcome(
    ids: { workspaceId: string; streamId: string; conversationId: string },
    outcome: CaptureOutcome,
    extra?: {
      memoCount?: number
      retiredCount?: number
      isRevision?: boolean
      confidence?: number
      settlesOpenActionItem?: boolean
    }
  ): void {
    logger.info({ ...ids, outcome, ...extra }, "Memo capture outcome")
    this.analyticsReporter.captureEvent({
      distinctId: `workspace:${ids.workspaceId}`,
      event: MEMO_CAPTURE_OUTCOME_EVENT,
      properties: { outcome, ...extra, $process_person_profile: false },
      groups: { workspace: ids.workspaceId },
    })
  }

  async processBatch(workspaceId: string, streamId: string): Promise<ProcessResult> {
    const claimToken = opaqueToken()
    const claimed = await StreamStateRepository.claimBatch(
      this.pool,
      workspaceId,
      streamId,
      claimToken,
      MEMO_BATCH_CLAIM_SECONDS
    )
    if (!claimed) return { processed: 0, memosCreated: 0 }

    try {
      return await this.runBatch(workspaceId, streamId, claimToken)
    } finally {
      await StreamStateRepository.releaseBatchClaim(this.pool, workspaceId, streamId, claimToken)
    }
  }

  private async runBatch(workspaceId: string, streamId: string, claimToken: string): Promise<ProcessResult> {
    const fetchedData = await withClient(this.pool, async (client) => {
      const pending = await PendingItemRepository.findUnprocessed(client, workspaceId, streamId, {
        limit: 50,
      })

      if (pending.length === 0) {
        return null
      }

      if (
        !isMemoryAutomationOn(await findMemoryModeStream(client, workspaceId, streamId)) ||
        (await this.host.streams.isSealed(client, workspaceId, streamId))
      ) {
        await PendingItemRepository.markProcessed(client, workspaceId, pending)
        return null
      }

      const memoScope = await resolveMemoScopeForStreamId(client, workspaceId, streamId)
      const readerAudience = memorizerAudience(memoScope)

      const sharedTree = await this.host.partner.findSharedTree(client, workspaceId, streamId)
      const sharedRootStreamId = sharedTree?.rootStreamId

      const streamMemos = {
        scopeUserId: memoScope.scopeUserId,
        audiences: [readerAudience],
        status: MemoStatuses.ACTIVE,
        limit: MEMORY_CONTEXT_LIMIT,
        sharedRootStreamId,
      }
      const existingMemos = await MemoRepository.findByStream(client, this.host, workspaceId, streamId, streamMemos)
      const openActionItems =
        existingMemos.length < MEMORY_CONTEXT_LIMIT
          ? existingMemos.filter((memo) => memo.knowledgeType === KnowledgeTypes.ACTION_ITEM)
          : await MemoRepository.findByStream(client, this.host, workspaceId, streamId, {
              ...streamMemos,
              knowledgeType: KnowledgeTypes.ACTION_ITEM,
            })

      const existingTags = await MemoRepository.getAllTags(client, this.host, workspaceId, {
        ...memoScope,
        sharedRootStreamId,
      })

      const conversationItemIds = pending.filter((p) => p.itemType === "conversation").map((p) => p.itemId)
      const conversations = new Map<string, NonNullable<Awaited<ReturnType<typeof ConversationRepository.findById>>>>()
      const conversationMessages = new Map<string, Map<string, Message | null>>()
      const existingConversationMemos = new Map<string, Memo[]>()
      const unreadable = new Map<string, unknown>()

      for (const convId of conversationItemIds) {
        const conv = await ConversationRepository.findById(client, workspaceId, convId)
        if (conv) {
          conversations.set(convId, conv)
          const msgs = await MessageRepository.findByIds(client, workspaceId, conv.messageIds)
          const live = [...msgs.values()].filter((message) => !message.deletedAt)
          let read: Message[]
          try {
            read = await this.host.partner.viewMessages(client, workspaceId, sharedTree, live)
          } catch (error) {
            unreadable.set(convId, error)
            continue
          }
          conversationMessages.set(convId, new Map(read.map((message) => [message.id, message])))
          const existingMemos = [
            ...(await MemoRepository.findActiveBySourceConversation(
              client,
              this.host,
              workspaceId,
              convId,
              [readerAudience],
              sharedRootStreamId
            )),
            ...(await MemoRepository.findActiveMessageMemosCitingEdited(
              client,
              this.host,
              workspaceId,
              conv.messageIds,
              memoScope.scopeUserId,
              [readerAudience],
              sharedRootStreamId
            )),
          ]
          existingConversationMemos.set(convId, existingMemos)
        }
      }

      const formattedConversations = new Map<string, string>()

      const authorIds = new Set<string>()
      for (const conv of conversations.values()) {
        for (const participantId of conv.participantIds) {
          authorIds.add(participantId)
        }
      }

      const authorTimezones = new Map<string, string | null>()
      const userNames = new Map<string, string>()
      const localeCounts = new Map<string, number>()
      if (authorIds.size > 0) {
        const members = await UserRepository.findByIds(client, workspaceId, Array.from(authorIds))
        for (const member of members) {
          authorTimezones.set(member.id, member.timezone)
          userNames.set(member.id, member.name)
          if (member.locale) localeCounts.set(member.locale, (localeCounts.get(member.locale) ?? 0) + 1)
        }
      }

      const settingLanguage = await this.host.context.memoLanguage(client, workspaceId)
      const explicitLanguage =
        typeof settingLanguage === "string" && settingLanguage.trim().length > 0 ? settingLanguage.trim() : undefined
      const fallbackLocale = mostCommon(localeCounts)
      const memoLanguage = explicitLanguage ?? (fallbackLocale ? localeToLanguageName(fallbackLocale) : undefined)

      return {
        pending,
        existingMemos,
        openActionItems,
        existingTags,
        conversations,
        conversationMessages,
        existingConversationMemos,
        formattedConversations,
        authorTimezones,
        userNames,
        memoLanguage,
        memoScope,
        readerAudience,
        sharedRootStreamId,
        unreadable,
      }
    })

    if (!fetchedData) {
      return { processed: 0, memosCreated: 0 }
    }

    const relativeTo = this.now()
    const allMessageRows = [...fetchedData.conversationMessages.values()].flatMap((messages) =>
      [...messages.values()].filter((message): message is Message => message !== null)
    )
    const enrichedMessages = fetchedData.sharedRootStreamId
      ? allMessageRows
      : await this.host.context.enrichWithLinkPreviews(this.pool, workspaceId, allMessageRows)
    const enrichedById = new Map(enrichedMessages.map((message) => [message.id, message]))
    const readThroughByConversation = new Map(
      fetchedData.pending.filter((p) => p.itemType === "conversation").map((p) => [p.itemId, p.readThrough])
    )
    const conversationWindows = new Map<string, ConversationWindow>()

    for (const [conversationId, messages] of fetchedData.conversationMessages) {
      const messageRows = [...messages.values()]
        .filter((message): message is Message => message !== null)
        .map((message) => enrichedById.get(message.id) ?? message)
      if (messageRows.length === 0) continue
      const window = selectConversationWindow(
        messageRows,
        readThroughByConversation.get(conversationId) ?? null,
        MEMO_CONVERSATION_WINDOW_CHARS
      )
      conversationWindows.set(conversationId, window)
      const formatted = await this.messageFormatter.formatMessages(this.pool, workspaceId, window.messages, {
        includeIds: true,
        relativeTo,
      })
      fetchedData.formattedConversations.set(conversationId, formatted)
    }

    const memosToCreate: MemoToCreate[] = []
    const memosToRetire: { conversationId: string; memoIds: string[]; windowMessageIds: string[] }[] = []
    const deferredItemIds = new Set<string>()
    const failedItemIds = new Set<string>()
    const classifiedReads = new Map<string, { id: string; fingerprint: string | null; readThrough: Date | null }>()
    const shownContextMemos = new Map(fetchedData.existingMemos.map((memo) => [memo.id, memo]))
    let memosCreated = 0
    let memosDeduped = 0

    const convItems = fetchedData.pending.filter((p) => p.itemType === "conversation")
    for (const item of convItems) {
      if (
        !(await StreamStateRepository.renewBatchClaim(
          this.pool,
          workspaceId,
          streamId,
          claimToken,
          MEMO_BATCH_CLAIM_SECONDS
        ))
      ) {
        logger.info({ streamId }, "Memo batch lost its stream claim — another batch took over")
        return { processed: 0, memosCreated: 0 }
      }
      try {
        if (fetchedData.unreadable.has(item.itemId)) throw fetchedData.unreadable.get(item.itemId)
        const conversation = fetchedData.conversations.get(item.itemId)
        if (!conversation) {
          logger.warn({ conversationId: item.itemId }, "Conversation not found for memo processing")
          continue
        }

        if (conversation.messageIds.length < MIN_CONVERSATION_MESSAGES) {
          continue
        }

        const messages = fetchedData.conversationMessages.get(item.itemId)
        if (!messages) {
          logger.warn({ conversationId: conversation.id }, "No messages found for conversation")
          continue
        }

        const messagesArray = Array.from(messages.values()).filter((m): m is Message => m !== null)
        if (messagesArray.length === 0) {
          logger.warn({ conversationId: conversation.id }, "No messages found for conversation")
          continue
        }

        const formattedMessages = fetchedData.formattedConversations.get(item.itemId)
        const window = conversationWindows.get(item.itemId)
        if (!formattedMessages || !window) {
          logger.warn({ conversationId: conversation.id }, "No formatted messages found")
          continue
        }

        const existingMemos = fetchedData.existingConversationMemos.get(item.itemId) ?? []
        const ownMemoIds = new Set(existingMemos.map((memo) => memo.id))
        const openActionItems = fetchedData.openActionItems.filter((memo) => !ownMemoIds.has(memo.id))

        const fingerprint = classificationFingerprint(conversation, messagesArray, existingMemos, openActionItems)
        if (item.classifiedFingerprint === fingerprint) {
          logger.debug(
            { conversationId: conversation.id },
            "Conversation unchanged since last classification — skipping"
          )
          continue
        }

        const firstUserMsg = messagesArray.find((m) => m.authorType === "user")
        const authorTimezone = firstUserMsg
          ? (fetchedData.authorTimezones.get(firstUserMsg.authorId) ?? undefined)
          : undefined

        if (!window.complete) deferredItemIds.add(item.id)
        classifiedReads.set(item.id, {
          id: item.id,
          fingerprint: window.complete ? fingerprint : null,
          readThrough: window.readThrough,
        })

        const classification = await this.classifier.classifyConversation(
          conversation,
          formattedMessages,
          existingMemos,
          openActionItems,
          { workspaceId, authorTimezone }
        )

        const settles = classification.settlesOpenActionItem
        const revises = classification.shouldReviseExisting
        const reachesMemorizer = settles || revises

        if (!classification.isKnowledgeWorthy && !reachesMemorizer) {
          this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "not_worthy")
          continue
        }

        if (
          !reachesMemorizer &&
          classification.confidence != null &&
          classification.confidence < MEMO_GEM_CONFIDENCE_FLOOR
        ) {
          this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "low_confidence", {
            confidence: classification.confidence,
          })
          continue
        }

        if (existingMemos.length > 0 && !reachesMemorizer) {
          this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "unchanged")
          continue
        }

        const isRevision = existingMemos.length > 0

        let nearest: Memo[] = []
        if (fetchedData.existingMemos.length >= MEMORY_CONTEXT_LIMIT) {
          const windowIds = new Set(window.messages.map((m) => m.id))
          const messageText = messagesArray
            .filter((m) => windowIds.has(m.id))
            .map((m) => m.contentMarkdown)
            .join("\n")
          const conversationText = messageText.trim() ? messageText : formattedMessages
          let conversationEmbedding: number[] | undefined
          try {
            ;[conversationEmbedding] = await this.embeddingService.embedBatch(
              [Array.from(conversationText).slice(-MEMORY_CONTEXT_EMBED_MAX_CHARS).join("")],
              { workspaceId, functionId: "memo-context-embedding" }
            )
            if (!conversationEmbedding) throw new Error("Embedding service returned no vector")
          } catch (error) {
            if (error instanceof AISpendDeniedError || item.failedAttempts + 1 < MEMO_MAX_FAILED_ATTEMPTS) throw error
            logger.warn(
              { error, conversationId: conversation.id, workspaceId, streamId },
              "Memo context embedding failed; capturing against the newest memos only"
            )
          }
          if (conversationEmbedding) {
            const found = await MemoRepository.findNearestInStream(this.pool, this.host, {
              workspaceId,
              streamId,
              embedding: conversationEmbedding,
              scope: fetchedData.memoScope.scope,
              scopeUserId: fetchedData.memoScope.scopeUserId,
              audiences: [fetchedData.readerAudience],
              sharedRootStreamId: fetchedData.sharedRootStreamId,
              limit: MEMORY_CONTEXT_NEAREST_LIMIT,
            })
            nearest = found.map(({ memo }) => memo)
          }
        }
        const shownIds = new Set([...fetchedData.existingMemos, ...existingMemos].map((m) => m.id))
        const memoryContext = [...fetchedData.existingMemos]
        for (const memo of [...nearest, ...(settles ? openActionItems : [])]) {
          if (shownIds.has(memo.id)) continue
          shownIds.add(memo.id)
          memoryContext.push(memo)
        }
        for (const memo of memoryContext) if (!shownContextMemos.has(memo.id)) shownContextMemos.set(memo.id, memo)

        const participants = conversation.participantIds.flatMap((id) => {
          const name = fetchedData.userNames.get(id)
          return name === undefined ? [] : [{ id, name }]
        })

        const { memos: contents, retiresMemoIds } = isRevision
          ? await this.memorizer.reviseMemo(formattedMessages, {
              memoryContext,
              content: window.messages,
              existingMemos,
              existingTags: fetchedData.existingTags,
              workspaceId,
              conversationId: conversation.id,
              authorTimezone,
              memoLanguage: fetchedData.memoLanguage,
              participants,
              now: this.now(),
            })
          : await this.memorizer.memorizeConversation(formattedMessages, {
              memoryContext,
              content: window.messages,
              existingTags: fetchedData.existingTags,
              workspaceId,
              conversationId: conversation.id,
              authorTimezone,
              memoLanguage: fetchedData.memoLanguage,
              participants,
              now: this.now(),
            })

        if (contents.length === 0 && retiresMemoIds.length === 0) {
          this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "empty", {
            isRevision,
            ...(settles && { settlesOpenActionItem: true }),
          })
          continue
        }

        const embeddings = await this.embeddingService.embedBatch(
          contents.map((c) => c.abstract),
          { workspaceId, functionId: "memo-embedding" }
        )
        if (embeddings.length !== contents.length) {
          throw new Error(
            `Embedding count mismatch for conversation ${conversation.id}: expected ${contents.length}, got ${embeddings.length}`
          )
        }

        for (let i = 0; i < contents.length; i++) {
          const content = contents[i]

          memosToCreate.push({
            id: memoId(),
            workspaceId,
            memoType: MemoTypes.CONVERSATION,
            sourceConversationId: conversation.id,
            title: content.title,
            abstract: content.abstract,
            keyPoints: content.keyPoints,
            sourceMessageIds: content.sourceMessageIds,
            participantIds: conversation.participantIds,
            knowledgeType: content.knowledgeType,
            tags: content.tags,
            status: MemoStatuses.ACTIVE,
            embedding: embeddings[i],
            scope: fetchedData.memoScope.scope,
            scopeUserId: fetchedData.memoScope.scopeUserId,
            sharedRootStreamId: fetchedData.sharedRootStreamId,
            supersedesMemoIds: content.supersedesMemoIds,
            ownerUserId: content.ownerUserId,
            dueAt: content.dueAt,
          })
        }
        if (retiresMemoIds.length > 0) {
          memosToRetire.push({
            conversationId: conversation.id,
            memoIds: retiresMemoIds,
            windowMessageIds: window.messages.map((m) => m.id),
          })
        }

        this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "memorized", {
          isRevision,
          memoCount: contents.length,
          retiredCount: retiresMemoIds.length,
          ...(settles && { settlesOpenActionItem: true }),
        })
      } catch (error) {
        classifiedReads.delete(item.id)
        deferredItemIds.delete(item.id)
        if (error instanceof AISpendDeniedError) {
          deferredItemIds.add(item.id)
          continue
        }
        failedItemIds.add(item.id)
        this.recordCaptureOutcome({ workspaceId, streamId, conversationId: item.itemId }, "failed")
        logger.error(
          { error, conversationId: item.itemId, workspaceId, streamId },
          "Failed to process conversation for memo"
        )
      }
    }

    if (failedItemIds.size > 0) {
      logger.warn(
        { workspaceId, streamId, itemsFailed: failedItemIds.size, totalItems: fetchedData.pending.length },
        "Some items failed during memo batch processing"
      )
    }

    const deferredInSave = new Set<string>()
    const saveBatch = async (client: PoolClient): Promise<boolean> => {
      memosDeduped = 0
      const retiredIds: string[] = []
      const memoryOn =
        isMemoryAutomationOn(await StreamRepository.findByIdForShare(client, workspaceId, streamId)) &&
        !(await this.host.streams.isSealed(client, workspaceId, streamId))

      await MemoRepository.lockStreamSaves(client, streamId)

      if (!(await StreamStateRepository.holdsBatchClaim(client, workspaceId, streamId, claimToken))) return false

      const writingConversationIds = new Set(
        [
          ...memosToCreate.flatMap((m) => m.sourceConversationId ?? []),
          ...memosToRetire.map((r) => r.conversationId),
        ].filter((id) => !deferredInSave.has(id))
      )
      const windowOf = (conversationId: string) => conversationWindows.get(conversationId)?.messages ?? []
      const windowChanged = (conversationId: string, revisionOf: (messageId: string) => number | undefined) =>
        windowOf(conversationId).some((read) => revisionOf(read.id) !== read.revision)
      const sources = await MessageRepository.findByIds(
        client,
        workspaceId,
        [...writingConversationIds].flatMap((id) => windowOf(id).map((m) => m.id))
      )
      const changedConversationIds = new Set(
        memoryOn
          ? [...writingConversationIds].filter((id) =>
              windowChanged(id, (messageId) => sources.get(messageId)?.revision)
            )
          : []
      )
      const heldBack = (conversationId: string) =>
        deferredInSave.has(conversationId) || changedConversationIds.has(conversationId)
      const sourced = memoryOn
        ? memosToCreate
            .filter((m) => !m.sourceConversationId || !heldBack(m.sourceConversationId))
            .map((m) => ({ ...m }))
        : []

      const observedVersions = new Map<string, number>()
      for (const m of [...shownContextMemos.values(), ...[...fetchedData.existingConversationMemos.values()].flat()]) {
        observedVersions.set(m.id, Math.min(observedVersions.get(m.id) ?? m.cardVersion, m.cardVersion))
      }
      const retirements = memoryOn ? memosToRetire.filter((r) => !heldBack(r.conversationId)) : []
      const retirableByConversation = new Map<string, string[]>()
      const addRetirable = (conversationId: string, ids: string[]) => {
        const retirable = retirableByConversation.get(conversationId) ?? [
          ...(fetchedData.existingConversationMemos.get(conversationId) ?? []).map((m) => m.id),
        ]
        retirable.push(...ids)
        retirableByConversation.set(conversationId, retirable)
      }
      for (const memo of sourced) {
        if (memo.sourceConversationId) addRetirable(memo.sourceConversationId, memo.supersedesMemoIds ?? [])
      }
      for (const retirement of retirements) addRetirable(retirement.conversationId, retirement.memoIds)
      const currentVersions = await MemoRepository.lockCardVersions(client, workspaceId, [
        ...new Set([...retirableByConversation.values()].flat()),
      ])
      const editedConversationIds = new Set(
        [...retirableByConversation]
          .filter(([, ids]) =>
            ids.some((id) => currentVersions.has(id) && currentVersions.get(id) !== observedVersions.get(id))
          )
          .map(([conversationId]) => conversationId)
      )
      for (const item of fetchedData.pending) {
        if (item.itemType !== "conversation") continue
        if (!editedConversationIds.has(item.itemId) && !heldBack(item.itemId)) continue
        deferredItemIds.add(item.id)
        classifiedReads.delete(item.id)
      }
      if (editedConversationIds.size > 0) {
        logger.info(
          { workspaceId, streamId, conversationIds: [...editedConversationIds] },
          "Deferred conversations whose prior memos were edited while the model ran"
        )
      }
      if (changedConversationIds.size > 0) {
        logger.info(
          { workspaceId, streamId, conversationIds: [...changedConversationIds] },
          "Deferred conversations whose messages changed while the model ran"
        )
      }
      if (deferredInSave.size > 0) {
        logger.info(
          { workspaceId, streamId, conversationIds: [...deferredInSave] },
          "Deferred conversations that settle a memo a batch-mate's duplicate retired"
        )
      }
      const newestSourceAt = (memo: MemoToCreate) =>
        Math.max(...memo.sourceMessageIds.map((id) => sources.get(id)?.createdAt.getTime() ?? 0))
      const savable = sourced
        .filter((m) => !m.sourceConversationId || !editedConversationIds.has(m.sourceConversationId))
        .sort((a, b) => newestSourceAt(a) - newestSourceAt(b))

      const createdMemos: MemoToCreate[] = []
      const wroteConversationIds = new Set<string>()
      const retiredBy = new Map<string, MemoToCreate[]>()
      const retiredInBatch = new Set<string>()
      const latestOf = (id: string, conversationId: string | undefined): string => {
        let current = id
        for (;;) {
          const next = (retiredBy.get(current) ?? []).filter((m) => m.sourceConversationId !== conversationId)
          if (next.length !== 1) return current
          current = next[0].id
        }
      }
      const retiredAsDuplicateBy = new Map<string, string | undefined>()
      const deferIfRetiredAsDuplicate = (ids: string[], conversationId: string | undefined) => {
        if (!conversationId) return
        const stranded = ids.some(
          (id) => retiredAsDuplicateBy.has(id) && retiredAsDuplicateBy.get(id) !== conversationId
        )
        if (stranded) throw new ConversationDeferredInSaveError(conversationId)
      }
      for (const memoData of savable) {
        const citedIds = (memoData.supersedesMemoIds ?? [])
          .filter((id) => !createdMemos.some((m) => m.id === id))
          .map((id) => latestOf(id, memoData.sourceConversationId))
        deferIfRetiredAsDuplicate(citedIds, memoData.sourceConversationId)
        const explicitSupersedeIds = await MemoRepository.filterSupersedable(client, workspaceId, citedIds, {
          conversationId: memoData.sourceConversationId ?? null,
          sourceMessageIds: memoData.sourceMessageIds,
        })
        if (explicitSupersedeIds.length < citedIds.length) {
          logger.info(
            {
              conversationId: memoData.sourceConversationId,
              memoId: memoData.id,
              keptIds: citedIds.filter((id) => !explicitSupersedeIds.includes(id)),
            },
            "Kept cited memo(s) whose sources are newer than the capture citing them"
          )
        }

        const duplicate = await MemoRepository.findNearDuplicate(client, this.host, {
          workspaceId,
          streamId,
          embedding: memoData.embedding,
          maxDistance: MEMO_DEDUP_DISTANCE,
          scope: memoData.scope,
          scopeUserId: memoData.scopeUserId,
          audiences: [fetchedData.readerAudience],
          sharedRootStreamId: memoData.sharedRootStreamId,
          ownerUserId: memoData.ownerUserId,
        })
        if (duplicate && !explicitSupersedeIds.includes(duplicate.memo.id)) {
          if (explicitSupersedeIds.length > 0) {
            if (memoData.sourceConversationId) wroteConversationIds.add(memoData.sourceConversationId)
            const ids = await MemoRepository.markSuperseded(
              client,
              workspaceId,
              explicitSupersedeIds,
              `Conclusion reversed; corrected knowledge already captured by ${duplicate.memo.id}`,
              duplicate.memo.id
            )
            for (const id of ids) retiredAsDuplicateBy.set(id, memoData.sourceConversationId)
            retiredIds.push(...ids)
            const retired = await MemoRepository.findByIdsInWorkspace(client, workspaceId, explicitSupersedeIds)
            await publishSharedMemoChanges(client, [...retired.values()])
          }
          memosDeduped++
          logger.info(
            { conversationId: memoData.sourceConversationId, title: memoData.title },
            "Skipped duplicate memo (knowledge already captured in this stream)"
          )
          continue
        }

        if (explicitSupersedeIds.length > 0) {
          memoData.parentMemoId = explicitSupersedeIds[0]
          const ids = await MemoRepository.markSuperseded(
            client,
            workspaceId,
            explicitSupersedeIds,
            `Conclusion reversed or replaced by revised capture ${memoData.id}`,
            memoData.id
          )
          ids.forEach((id) => retiredInBatch.add(id))
          retiredIds.push(...ids)
          logger.info(
            {
              conversationId: memoData.sourceConversationId,
              memoId: memoData.id,
              supersededIds: explicitSupersedeIds,
            },
            "Revised memo explicitly superseded reversed prior capture(s)"
          )
        }

        const toSupersede = memoData.sourceConversationId
          ? (
              await MemoRepository.findSameConversationNear(client, {
                workspaceId,
                conversationId: memoData.sourceConversationId,
                embedding: memoData.embedding,
                maxDistance: MEMO_SUPERSEDE_DISTANCE,
                excludeIds: [...createdMemos.map((m) => m.id), ...explicitSupersedeIds],
                ownerUserId: memoData.ownerUserId,
              })
            ).filter((s) => currentVersions.has(s.memo.id))
          : []
        if (toSupersede.length > 0) {
          memoData.parentMemoId = memoData.parentMemoId ?? toSupersede[0].memo.id
          const ids = await MemoRepository.markSuperseded(
            client,
            workspaceId,
            toSupersede.map((s) => s.memo.id),
            `Superseded by revised capture ${memoData.id}`,
            memoData.id
          )
          ids.forEach((id) => retiredInBatch.add(id))
          retiredIds.push(...ids)
          logger.info(
            {
              conversationId: memoData.sourceConversationId,
              memoId: memoData.id,
              supersededIds: toSupersede.map((s) => s.memo.id),
            },
            "Revised memo superseded prior capture(s) from the same conversation"
          )
        }

        memoData.replacesMemoIds = [...explicitSupersedeIds, ...toSupersede.map((s) => s.memo.id)]
        for (const id of memoData.replacesMemoIds) {
          retiredBy.set(id, [...(retiredBy.get(id) ?? []), memoData])
        }

        const explicitlyRetired = await MemoRepository.findByIdsInWorkspace(client, workspaceId, explicitSupersedeIds)
        const retired = [...explicitlyRetired.values(), ...toSupersede.map((s) => s.memo)]
        Object.assign(memoData, inheritedReach(retired, streamId))

        const { embedding, ...memoFields } = memoData
        await MemoRepository.insert(client, {
          ...memoFields,
          sourceMessageIds: [
            ...new Set([
              ...memoData.sourceMessageIds,
              ...retired.filter((m) => retiredInBatch.has(m.id)).flatMap((m) => m.sourceMessageIds),
            ]),
          ],
        })
        await MemoRepository.updateEmbedding(client, workspaceId, memoData.id, embedding)
        await OutboxRepository.insert(client, "memo:created", {
          workspaceId,
          streamId: fetchedData.memoScope.rootStreamId,
          memoId: memoData.id,
          ...(memoData.scopeUserId ? { scopeUserId: memoData.scopeUserId } : {}),
        })
        createdMemos.push(memoData)
        if (memoData.sourceConversationId) wroteConversationIds.add(memoData.sourceConversationId)
      }
      memosCreated = createdMemos.length

      for (const retirement of retirements) {
        if (editedConversationIds.has(retirement.conversationId)) continue
        const latestIds = retirement.memoIds.map((id) => latestOf(id, retirement.conversationId))
        deferIfRetiredAsDuplicate(latestIds, retirement.conversationId)
        const memoIds = latestIds.filter((id) => {
          const successor = createdMemos.find((m) => m.id === id)
          return !successor || successor.knowledgeType === KnowledgeTypes.ACTION_ITEM
        })
        const retirable = await MemoRepository.filterSupersedable(client, workspaceId, memoIds, {
          conversationId: retirement.conversationId,
          sourceMessageIds: retirement.windowMessageIds,
        })
        const doneIds = await MemoRepository.markSuperseded(
          client,
          workspaceId,
          retirable,
          `Action item done or dropped in conversation ${retirement.conversationId}`,
          null
        )
        if (doneIds.length === 0) continue
        retiredIds.push(...doneIds)
        wroteConversationIds.add(retirement.conversationId)
        const retired = await MemoRepository.findByIdsInWorkspace(client, workspaceId, doneIds)
        await publishSharedMemoChanges(client, [...retired.values()])
        logger.info(
          { conversationId: retirement.conversationId, retiredIds: doneIds },
          "Retired action items whose work is done or dropped"
        )
      }

      const memosByConversation = new Map<string, MemoToCreate[]>()
      for (const memo of createdMemos) {
        if (!memo.sourceConversationId) {
          logger.warn(
            { memoId: memo.id, workspaceId, streamId },
            "Memo missing sourceConversationId — skipping capture event"
          )
          continue
        }
        const group = memosByConversation.get(memo.sourceConversationId) ?? []
        group.push(memo)
        memosByConversation.set(memo.sourceConversationId, group)
      }
      await this.host.captures.recordCaptured(client, {
        workspaceId,
        streamId,
        memos: [...memosByConversation].flatMap(([conversationId, group]) =>
          group.map((memo) => toCapturedMemo(memo, conversationId))
        ),
      })
      await this.host.captures.recordRetired(client, { workspaceId, memoIds: retiredIds })
      if (memosByConversation.size > 0) {
        logger.info(
          { workspaceId, streamId, conversations: memosByConversation.size },
          "memos:captured timeline events inserted"
        )
      }

      await PendingItemRepository.recordClassifiedReads(client, workspaceId, [...classifiedReads.values()])

      const itemsToMark = fetchedData.pending.filter((p) => !deferredItemIds.has(p.id) && !failedItemIds.has(p.id))
      if (itemsToMark.length > 0) {
        await PendingItemRepository.markProcessed(client, workspaceId, itemsToMark)
      }

      const givenUp = (
        await PendingItemRepository.recordFailedAttempts(
          client,
          workspaceId,
          fetchedData.pending.filter((p) => failedItemIds.has(p.id)),
          MEMO_MAX_FAILED_ATTEMPTS
        )
      ).filter((p) => p.processedAt !== null)
      if (givenUp.length > 0) {
        logger.error(
          {
            workspaceId,
            streamId,
            conversationIds: givenUp.map((p) => p.itemId),
            maxAttempts: MEMO_MAX_FAILED_ATTEMPTS,
          },
          "Memo capture gave up on conversations after repeated failures"
        )
      }

      await StreamStateRepository.markProcessed(client, workspaceId, streamId)

      const held = await MessageRepository.shareLockRevisionsSkipLocked(
        client,
        workspaceId,
        [...wroteConversationIds].flatMap((id) => windowOf(id).map((m) => m.id))
      )
      const changed = [...wroteConversationIds].filter((id) => windowChanged(id, (messageId) => held.get(messageId)))
      if (changed.length > 0) throw new ConversationMessagesChangedError(changed)
      return true
    }
    let saved: boolean
    for (;;) {
      try {
        saved = await withTransaction(this.pool, saveBatch)
        break
      } catch (error) {
        if (!(error instanceof ConversationDeferredInSaveError)) throw error
        deferredInSave.add(error.conversationId)
      }
    }
    if (!saved) return { processed: 0, memosCreated: 0 }

    const processed = fetchedData.pending.length - deferredItemIds.size - failedItemIds.size
    logger.info(
      { workspaceId, streamId, processed, deferred: deferredItemIds.size, memosCreated, memosDeduped },
      "Memo batch processed"
    )

    return { processed, memosCreated }
  }

  async saveMemo(params: SaveMemoParams): Promise<SaveMemoResult> {
    return this.saveMemoWithAuthority(params)
  }

  async saveMemoGenerated(principal: StreamWritePrincipal, params: SaveMemoParams): Promise<SaveMemoResult> {
    return this.saveMemoWithAuthority(params, principal)
  }

  private async saveMemoWithAuthority(
    params: SaveMemoParams,
    principal?: StreamWritePrincipal
  ): Promise<SaveMemoResult> {
    const {
      workspaceId,
      streamId,
      sessionId,
      sourceStreamIds,
      provenanceStreamIds,
      audience,
      requiresBrowse,
      title,
      abstract,
      keyPoints,
      tags,
      knowledgeType,
      sourceMessageIds,
      invokingUserId,
      scope: scopeOverride,
    } = params

    if (sourceMessageIds.length === 0) {
      return { ok: false, reason: "no_source_messages" }
    }

    const [embedding] = await this.embeddingService.embedBatch([abstract], {
      workspaceId,
      functionId: "memo-embedding",
    })
    if (!embedding) {
      throw new Error(`Embedding failed for save_memo in stream ${streamId}`)
    }

    const newMemoId = memoId()

    return withTransaction(this.pool, async (client) => {
      if (principal) {
        await this.host.writes.assertWritable(client, { workspaceId, streamId, principal })
      }

      const natural = await resolveMemoScopeForStreamId(client, workspaceId, streamId)

      await MemoRepository.lockStreamSaves(client, natural.rootStreamId)

      const sourceMessages = await MessageRepository.findByIdsInStreams(
        client,
        workspaceId,
        sourceMessageIds,
        sourceStreamIds
      )
      const resolvedSourceIds = sourceMessageIds.filter((id) => sourceMessages.has(id))
      if (resolvedSourceIds.length === 0) {
        logger.info({ streamId, sourceMessageIds }, "save_memo: no in-stream source messages — rejecting")
        return { ok: false, reason: "no_source_messages" }
      }
      const participantIds = Array.from(
        new Set(
          resolvedSourceIds
            .map((id) => sourceMessages.get(id))
            .filter((m): m is Message => m !== undefined && m.authorType === AuthorTypes.USER)
            .map((m) => m.authorId)
        )
      )

      let resolvedScope = natural.scope
      let resolvedScopeUserId = natural.scopeUserId
      if (scopeOverride === MemoScopes.WORKSPACE) {
        const root = await StreamRepository.findById(client, workspaceId, natural.rootStreamId)
        if (root?.type !== StreamTypes.ASIDE) {
          resolvedScope = MemoScopes.WORKSPACE
          resolvedScopeUserId = null
        }
      } else if (scopeOverride === MemoScopes.USER && invokingUserId) {
        resolvedScope = MemoScopes.USER
        resolvedScopeUserId = invokingUserId
      }

      const captureLeaksToStream = resolvedScope === MemoScopes.USER && natural.scope !== MemoScopes.USER

      const duplicate = await MemoRepository.findNearDuplicate(client, this.host, {
        workspaceId,
        streamId,
        embedding,
        maxDistance: MEMO_DEDUP_DISTANCE,
        scope: resolvedScope,
        scopeUserId: resolvedScopeUserId,
        audiences: [audience ?? { kind: "room", roomStreamId: natural.rootStreamId }],
      })
      if (duplicate) {
        logger.info(
          { streamId, existingMemoId: duplicate.memo.id, distance: duplicate.distance },
          "save_memo: knowledge already captured in this stream — returning existing memo"
        )
        return { ok: true, memoId: duplicate.memo.id, title: duplicate.memo.title, deduped: true, scope: resolvedScope }
      }

      await MemoRepository.insert(client, {
        id: newMemoId,
        workspaceId,
        memoType: MemoTypes.MESSAGE,
        sourceMessageId: resolvedSourceIds[0],
        title,
        abstract,
        keyPoints,
        sourceMessageIds: resolvedSourceIds,
        participantIds,
        knowledgeType,
        tags,
        status: MemoStatuses.ACTIVE,
        authoredByKind: AuthoredByKinds.AGENT,
        sourceSessionId: sessionId ?? undefined,
        sourceStreamIds: [...provenanceStreamIds, ...sourceStreamIds],
        requiresBrowse,
        scope: resolvedScope,
        scopeUserId: resolvedScopeUserId,
      })
      await MemoRepository.updateEmbedding(client, workspaceId, newMemoId, embedding)
      await OutboxRepository.insert(client, "memo:created", {
        workspaceId,
        streamId: natural.rootStreamId,
        memoId: newMemoId,
        ...(resolvedScopeUserId ? { scopeUserId: resolvedScopeUserId } : {}),
      })

      if (!captureLeaksToStream) {
        const sourceConversation = await ConversationRepository.findPrimaryByMessageId(
          client,
          workspaceId,
          resolvedSourceIds[0]
        )
        await this.host.captures.recordCaptured(client, {
          workspaceId,
          streamId,
          memos: [
            {
              memoId: newMemoId,
              title,
              abstract,
              knowledgeType,
              sourceMessageIds: resolvedSourceIds,
              conversationId: sourceConversation?.id ?? null,
              ownerUserId: null,
              dueAt: null,
              replacesMemoIds: [],
            },
          ],
        })
      }

      logger.info({ streamId, memoId: newMemoId, sessionId, scope: resolvedScope }, "save_memo: agent memo created")
      return { ok: true, memoId: newMemoId, title, deduped: false, scope: resolvedScope }
    })
  }

  async captureSessionReflection(params: CaptureSessionReflectionParams): Promise<CaptureSessionReflectionResult> {
    const {
      workspaceId,
      streamId,
      sessionId,
      digest,
      anchorMessageId,
      participantIds,
      citedStreamIds,
      citedMessageIds,
      requiresBrowse,
      authorTimezone,
    } = params
    const none = { classified: false, captured: 0, deduped: 0 }

    const context = await withClient(this.pool, async (client) => {
      const memoScope = await resolveMemoScopeForStreamId(client, workspaceId, streamId)
      const existingMemos = await MemoRepository.findByStream(client, this.host, workspaceId, streamId, {
        scopeUserId: memoScope.scopeUserId,
        audiences: [memorizerAudience(memoScope)],
        status: MemoStatuses.ACTIVE,
        limit: MEMORY_CONTEXT_LIMIT,
      })
      const existingTags = await MemoRepository.getAllTags(client, this.host, workspaceId, memoScope)
      const settingLanguage = await this.host.context.memoLanguage(client, workspaceId)
      const memoLanguage =
        typeof settingLanguage === "string" && settingLanguage.trim().length > 0 ? settingLanguage.trim() : undefined
      const citedStreams = await StreamRepository.findByIds(client, workspaceId, citedStreamIds)
      const inRootStreamIds = citedStreams
        .filter((s) => (s.rootStreamId ?? s.id) === memoScope.rootStreamId)
        .map((s) => s.id)
      const inRootMessages = await MessageRepository.findByIdsInStreams(
        client,
        workspaceId,
        citedMessageIds,
        inRootStreamIds
      )
      const sourceMessageIds = [
        anchorMessageId,
        ...citedMessageIds.filter((id) => id !== anchorMessageId && inRootMessages.has(id)),
      ]
      return { existingMemos, existingTags, memoLanguage, memoScope, sourceMessageIds }
    })

    const classification = await this.classifier.classifyConversation(
      { id: sessionId, topicSummary: null, participantIds },
      digest,
      context.existingMemos,
      [],
      { workspaceId, authorTimezone }
    )
    if (!classification.isKnowledgeWorthy) return none
    if (classification.confidence != null && classification.confidence < MEMO_GEM_CONFIDENCE_FLOOR) {
      logger.info(
        { sessionId, streamId, confidence: classification.confidence, threshold: MEMO_GEM_CONFIDENCE_FLOOR },
        "reflective capture skipped — low classifier confidence"
      )
      return none
    }

    const { memos: generated } = await this.memorizer.memorizeConversation(digest, {
      memoryContext: context.existingMemos,
      content: [],
      existingTags: context.existingTags,
      workspaceId,
      streamId,
      authorTimezone,
      memoLanguage: context.memoLanguage,
      now: this.now(),
    })
    const contents = generated
      .flatMap((content) => {
        const knowledgeType = MEMO_REFLECTIVE_KNOWLEDGE_TYPE[content.knowledgeType]
        if (knowledgeType === content.knowledgeType) return [content]
        logger.info(
          { sessionId, streamId, title: content.title, knowledgeType: content.knowledgeType, storedAs: knowledgeType },
          knowledgeType
            ? "reflective capture — knowledge type relabelled"
            : "reflective capture — knowledge type dropped"
        )
        return knowledgeType ? [{ ...content, knowledgeType }] : []
      })
      .slice(0, MEMO_REFLECTIVE_MAX_MEMOS)
    if (contents.length === 0) {
      logger.info({ sessionId, streamId }, "reflective capture — memorizer returned no memos")
      return { classified: true, captured: 0, deduped: 0 }
    }

    const embeddings = await this.embeddingService.embedBatch(
      contents.map((c) => c.abstract),
      { workspaceId, functionId: "memo-embedding" }
    )
    if (embeddings.length !== contents.length) {
      throw new Error(
        `Embedding count mismatch for reflective capture ${sessionId}: expected ${contents.length}, got ${embeddings.length}`
      )
    }

    return withTransaction(this.pool, async (client) => {
      const root = await StreamRepository.findByIdForShare(client, workspaceId, context.memoScope.rootStreamId)
      if (!isMemoryAutomationOn(root)) {
        logger.info({ sessionId, streamId }, "reflective capture — memory switched off before save")
        return { classified: true, captured: 0, deduped: 0 }
      }

      await MemoRepository.lockStreamSaves(client, context.memoScope.rootStreamId)

      const sources = await MessageRepository.findByIds(client, workspaceId, context.sourceMessageIds)
      if (context.sourceMessageIds.some((id) => !sources.get(id) || sources.get(id)?.deletedAt)) {
        logger.info({ sessionId, streamId }, "reflective capture — a source was deleted before save")
        return { classified: true, captured: 0, deduped: 0 }
      }

      const capturedMemos: Omit<CapturedMemo, "conversationId">[] = []
      let deduped = 0
      for (let i = 0; i < contents.length; i++) {
        const content = contents[i]
        const embedding = embeddings[i]

        const duplicate = await MemoRepository.findNearDuplicate(client, this.host, {
          workspaceId,
          streamId,
          embedding,
          maxDistance: MEMO_DEDUP_DISTANCE,
          scope: context.memoScope.scope,
          scopeUserId: context.memoScope.scopeUserId,
          audiences: [memorizerAudience(context.memoScope)],
        })
        if (duplicate) {
          deduped++
          logger.info(
            { sessionId, streamId, existingMemoId: duplicate.memo.id, distance: duplicate.distance },
            "reflective capture — knowledge already captured in this stream"
          )
          continue
        }

        const newMemoId = memoId()
        await MemoRepository.insert(client, {
          id: newMemoId,
          workspaceId,
          memoType: MemoTypes.MESSAGE,
          sourceMessageId: anchorMessageId,
          title: content.title,
          abstract: content.abstract,
          keyPoints: content.keyPoints,
          sourceMessageIds: context.sourceMessageIds,
          participantIds,
          knowledgeType: content.knowledgeType,
          tags: content.tags,
          status: MemoStatuses.ACTIVE,
          authoredByKind: AuthoredByKinds.AGENT,
          sourceSessionId: sessionId,
          sourceStreamIds: [...citedStreamIds, streamId, context.memoScope.rootStreamId],
          requiresBrowse,
          scope: context.memoScope.scope,
          scopeUserId: context.memoScope.scopeUserId,
        })
        await MemoRepository.updateEmbedding(client, workspaceId, newMemoId, embedding)
        await OutboxRepository.insert(client, "memo:created", {
          workspaceId,
          streamId: context.memoScope.rootStreamId,
          memoId: newMemoId,
          ...(context.memoScope.scopeUserId ? { scopeUserId: context.memoScope.scopeUserId } : {}),
        })
        capturedMemos.push({
          memoId: newMemoId,
          title: content.title,
          abstract: content.abstract,
          knowledgeType: content.knowledgeType,
          sourceMessageIds: [anchorMessageId],
          ownerUserId: null,
          dueAt: null,
          replacesMemoIds: [],
        })
      }

      if (capturedMemos.length > 0) {
        const anchorConversation = await ConversationRepository.findPrimaryByMessageId(
          client,
          workspaceId,
          anchorMessageId
        )
        await this.host.captures.recordCaptured(client, {
          workspaceId,
          streamId,
          memos: capturedMemos.map((memo) => ({ ...memo, conversationId: anchorConversation?.id ?? null })),
        })
      }

      logger.info(
        { sessionId, streamId, captured: capturedMemos.length, deduped },
        "reflective session capture complete"
      )
      return { classified: true, captured: capturedMemos.length, deduped }
    })
  }
}
