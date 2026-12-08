import type { Pool, PoolClient } from "pg"
import { ulid } from "ulid"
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
import { PendingItemRepository, type PendingMemoItem } from "./pending-item-repository"
import { classificationFingerprint } from "./classification-fingerprint"
import { selectConversationWindow, type ConversationWindow } from "./conversation-window"
import type { ConversationClassifier } from "./classifier"
import type { ConversationMemorizer } from "./memorizer"
import { memoId } from "@threahq/backend-common"
import { logger } from "@threahq/backend-common"
import {
  MemoTypes,
  MemoStatuses,
  MemoScopes,
  StreamTypes,
  Visibilities,
  AuthorTypes,
  AuthoredByKinds,
  ConversationStatuses,
  KnowledgeTypes,
  type KnowledgeType,
  type MemoScope,
} from "@threahq/types"
import {
  MEMO_GEM_CONFIDENCE_FLOOR,
  MEMO_SINGLE_MESSAGE_AGE_GATE_MS,
  MEMO_ACTIVE_CONVERSATION_QUIET_MS,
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

/** One per classified conversation; the capture rate is `memorized` over all of them. */
type CaptureOutcome = "memorized" | "not_worthy" | "low_confidence" | "unchanged" | "empty" | "failed"

/** A memo save found a message it read changed, or held by a writer, at commit: nothing was saved, and the batch runs again. */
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

/** Key with the highest count, or undefined when the map is empty. */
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

/**
 * Resolve a `users.locale` (BCP-47, e.g. "sv-SE") to an English language name
 * ("Swedish") so the memorizer prompt reads "WRITE EVERY MEMO IN Swedish", not
 * "…IN sv-SE". Falls back to the raw value if the runtime can't resolve it.
 */
function localeToLanguageName(locale: string): string {
  const primary = locale.split(/[-_]/)[0]
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(primary) ?? locale
  } catch {
    return locale
  }
}

/**
 * Visibility tier for memos the passive pipeline extracts from `stream` (roadmap
 * 6.4). A private scratchpad is the solo-first "about you" surface — a single
 * unambiguous owner (`created_by`), so its knowledge is that user's private tier.
 * Everything else (channels, public scratchpads, and DMs — two participants with
 * no single owner) stays `workspace`-scoped and is gated by stream access
 * (INV-62); `save_memo` can still opt an individual memo into `user` scope.
 */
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

/**
 * Who reads what the memorizer extracts from a stream. A user-scoped memo is read by its
 * owner alone, so the owner's own agent memos citing their private streams stay in view;
 * anything else is read by the whole room and sees only what the room reads.
 */
function memorizerAudience(memoScope: {
  scope: MemoScope
  scopeUserId: string | null
  rootStreamId: string
}): MemoAudience {
  return memoScope.scope === MemoScopes.USER && memoScope.scopeUserId
    ? { kind: "users", userIds: [memoScope.scopeUserId] }
    : { kind: "room", roomStreamId: memoScope.rootStreamId }
}

/**
 * Load `streamId`'s effective root (a thread carries no type/visibility of its
 * own — INV-62) and derive the extracted-memo tier from it. `save_memo` and
 * reflective capture bind to `session.streamId`, which can be a thread inside a
 * private scratchpad; resolving to the root first keeps their memos in the
 * owner's private tier instead of silently falling through to `workspace`. The
 * batch path already passes a top-level stream, so this is a no-op there.
 *
 * `rootStreamId` is that same resolved root, returned so callers routing a
 * memo's `memo:created` reach the root's audience rather than whoever happens
 * to have a thread open.
 */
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
  /** Visibility tier (roadmap 6.4): `user` for a private scratchpad's owner, else `workspace`. */
  scope: import("@threahq/types").MemoScope
  /** Owner for `user` scope; null otherwise (DB CHECK enforces the pairing). */
  scopeUserId: string | null
  sharedRootStreamId?: string
  /** Set at save time when this memo supersedes a prior capture from its conversation. */
  parentMemoId?: string
  /** Memos the memorizer explicitly retired (reversed/replaced conclusion), pre-validated. */
  supersedesMemoIds?: string[]
  /** Inherited from the memos this one retires when any of them reached fewer readers than its location. */
  sourceStreamIds?: string[]
  requiresBrowse?: boolean
  ownerUserId?: string | null
  dueAt?: Date | null
  replacesMemoIds?: string[]
}

/**
 * A revision may carry what the memos it retires said, so it reaches no reader they were hidden from:
 * once any of them is agent-written or has sources, it takes their sources plus its own stream, and
 * needs browse when any of them did (a legacy agent memo without sources always does).
 */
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

/**
 * An explicit "remember this" from a persona via the `save_memo` tool (roadmap
 * 6.2). `streamId` is the stream the turn runs in — it scopes dedup and where
 * the capture event lands. `sessionId` is provenance (the writing session), null
 * when a caller writes outside a session. `sourceMessageIds` (≥1) anchors the
 * memo to real messages so it satisfies the `memo_type = 'message'` source
 * constraint and can point back at what the knowledge came from.
 */
export interface SaveMemoParams {
  workspaceId: string
  streamId: string
  sessionId: string | null
  /**
   * The turn's own stream family — the addressed stream and its effective root.
   * `sourceMessageIds` is LLM-supplied, so source messages are resolved scoped to
   * these streams: a cited id outside this family (another workspace, an
   * inaccessible stream, or a *broader* stream than the one the agent is working
   * in) is dropped. This binds the memo's retrieval access — which memos inherit
   * from their source stream (INV-62) — to exactly the stream that produced it,
   * so an agent memo is never visible to a wider audience than the passive
   * pipeline would give the same conversation. Never persisted / folded into
   * `participant_ids` when it fails the scope.
   */
  sourceStreamIds: string[]
  /**
   * Streams whose content reached the model this turn beyond the turn's own
   * family. Stored on the memo with the family so a reader needs access to all
   * of them; a superset only narrows the audience, a subset leaks.
   */
  provenanceStreamIds: string[]
  /** Who the agent wrote for; only memos it reads count as duplicates. Null when unresolved: then only memos the room reads do. */
  audience: MemoAudience | null
  /** The turn's audience browsed the workspace, so member-only content may have reached the model: readers who cannot browse never see the memo. */
  requiresBrowse: boolean
  title: string
  abstract: string
  keyPoints: string[]
  tags: string[]
  knowledgeType: KnowledgeType
  sourceMessageIds: string[]
  /**
   * The human the agent is serving (roadmap 6.4) — the owner of a `user`-scoped
   * save. Null for system-triggered turns; a `user`-scope request without it
   * falls back to the stream's natural tier (an ownerless `user` memo is
   * impossible per the DB CHECK).
   */
  invokingUserId?: string | null
  /**
   * Explicit visibility override from the tool: `'user'` files the memo in the
   * invoking user's private tier, `'workspace'` shares it. Omitted ⇒ the memo
   * inherits the save stream's natural tier (a private scratchpad → the owner's
   * private tier), matching passive extraction.
   */
  scope?: MemoScope
}

/**
 * `deduped: true` means an equivalent memo was already captured in this stream,
 * so `memoId` points at that existing row and nothing new was written — the
 * knowledge is retained either way, and the tool tells the model it's already
 * remembered rather than stacking a near-duplicate.
 */
export type SaveMemoResult =
  | { ok: true; memoId: string; title: string; deduped: boolean; scope: MemoScope }
  | { ok: false; reason: "no_source_messages" }

/**
 * Reflective capture over a completed session's digest (roadmap 6.3). The
 * classifier + memorizer run on the session's tool-work digest + reply (a second
 * caller of the same pipeline, INV-35), and any resulting memos anchor to
 * `anchorMessageId` — the session's own in-stream trigger/reply message — so they
 * stay `memo_type: 'message'` and inherit that stream's retrieval access
 * unchanged (INV-8/INV-62). `authored_by_kind: 'agent'` + `sessionId` mark the
 * provenance. Idempotency is the caller's job (the `reflective_captured_at` CAS).
 */
export interface CaptureSessionReflectionParams {
  workspaceId: string
  streamId: string
  sessionId: string
  /** Labeled session digest (trigger + research findings + replies). */
  digest: string
  /** The session's own real in-stream message the memos anchor to. */
  anchorMessageId: string
  /** Human participants across the session (a memo's `participant_ids`). */
  participantIds: string[]
  /** Streams the session's research cited. */
  citedStreamIds: string[]
  /** Messages the session's research cited; those in the session's root become memo sources after the anchor. */
  citedMessageIds: string[]
  /** The session ran for readers who browse the workspace, so its digest may hold member-only content: readers who cannot browse never see the memos. */
  requiresBrowse: boolean
  authorTimezone?: string
}

/**
 * `classified` is whether the classifier judged the digest knowledge-worthy and
 * confident enough to memorize; when false, nothing was written. `captured` is
 * memos inserted, `deduped` those dropped as near-duplicates of existing stream
 * knowledge — the knowledge is retained either way.
 */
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

  /**
   * Counted as a PostHog service event grouped by workspace, with no person
   * profile and no content, so it holds for users who denied analytics.
   */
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

  /** One batch per stream at a time: a stream another batch holds is skipped. */
  async processBatch(workspaceId: string, streamId: string): Promise<ProcessResult> {
    const claimToken = ulid()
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

  /**
   * Three-phase fetch / AI / save so no DB connection is held during AI calls,
   * which can take 1-5+ seconds (INV-41).
   *
   * Single-message conversations are deferred (not marked processed) until they are
   * at least MEMO_SINGLE_MESSAGE_AGE_GATE_MS old, giving time for replies to arrive.
   * Deferred streams are retried on the next quiet-interval cycle (cheap no-op, no AI).
   */
  private async runBatch(workspaceId: string, streamId: string, claimToken: string): Promise<ProcessResult> {
    const fetchedData = await withClient(this.pool, async (client) => {
      const pending = await PendingItemRepository.findUnprocessed(client, workspaceId, streamId, {
        limit: 50,
      })

      if (pending.length === 0) {
        return null
      }

      // Queued before memory was switched off: dropped, not captured.
      if (!isMemoryAutomationOn(await findMemoryModeStream(client, workspaceId, streamId))) {
        await PendingItemRepository.markProcessed(client, workspaceId, pending)
        return null
      }

      // The visibility tier for everything extracted this batch depends only on
      // the (top-level) stream — memos from a private scratchpad are the owner's
      // private tier (roadmap 6.4). The model sees only memos in that tier.
      const memoScope = await resolveMemoScopeForStreamId(client, workspaceId, streamId)
      // The model is shown, and dedupes against, only memos its readers read.
      const readerAudience = memorizerAudience(memoScope)

      // While the channel is shared, the batch reads it as the partner does and
      // sees only memos made that way, so what it captures can cross with it.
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
      // Below the limit the newest memos are every memo; at it, newer memos can
      // have crowded out an action item that is still open.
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
            // Fails this conversation alone, through Phase 2's capped retries,
            // rather than stalling every conversation queued for the stream.
            unreadable.set(convId, error)
            continue
          }
          conversationMessages.set(convId, new Map(read.map((message) => [message.id, message])))
          // A saved or reflective memo citing a message edited since is shown
          // beside the conversation's own memos, so the classifier keeps it
          // through a typo fix and a revision can supersede it. Same tier only:
          // a private memo must never feed a shared revision, nor a pre-share one a crossing revision.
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

      // Fetch author timezones for date anchoring in memos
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

      // Canonical memo language: the workspace admin setting wins; otherwise
      // default to the participants' most common locale so a single-language
      // stream gets consistent memos (and cross-language duplicates can't form).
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

    // Format completed preview-card metadata into the same transcript consumed
    // by classification and memorization. Memo accumulation is
    // delayed, so unlike send-time AI consumers it does not need to poll.
    const relativeTo = this.now()
    const allMessageRows = [...fetchedData.conversationMessages.values()].flatMap((messages) =>
      [...messages.values()].filter((message): message is Message => message !== null)
    )
    // A shared channel's partner sees no previews; the host fetched them, some with its own integrations.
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

        // Defer young single-message conversations — give time for replies to arrive
        if (conversation.messageIds.length === 1) {
          const ageMs = this.now().getTime() - new Date(conversation.lastActivityAt).getTime()
          if (ageMs < MEMO_SINGLE_MESSAGE_AGE_GATE_MS) {
            deferredItemIds.add(item.id)
            logger.debug(
              { conversationId: conversation.id, ageMs, threshold: MEMO_SINGLE_MESSAGE_AGE_GATE_MS },
              "Deferring young single-message conversation"
            )
            continue
          }
        }

        // Settle gate: an active conversation touched moments ago is mid-flight.
        // Memorizing it snapshots a live debate — each swing of an unsettled
        // decision becomes its own "decision" memo. Defer until the conversation
        // resolves/stalls or goes quiet; the item retries each batch cycle, and
        // resolution queues a fresh item, so settle-time capture is never missed.
        if (conversation.status === ConversationStatuses.ACTIVE) {
          const quietMs = this.now().getTime() - new Date(conversation.lastActivityAt).getTime()
          if (quietMs < MEMO_ACTIVE_CONVERSATION_QUIET_MS) {
            deferredItemIds.add(item.id)
            logger.debug(
              { conversationId: conversation.id, quietMs, threshold: MEMO_ACTIVE_CONVERSATION_QUIET_MS },
              "Deferring active conversation until it settles"
            )
            continue
          }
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

        // Pre-formatted in Phase 1 while a connection was held (INV-41).
        const formattedMessages = fetchedData.formattedConversations.get(item.itemId)
        const window = conversationWindows.get(item.itemId)
        if (!formattedMessages || !window) {
          logger.warn({ conversationId: conversation.id }, "No formatted messages found")
          continue
        }

        const existingMemos = fetchedData.existingConversationMemos.get(item.itemId) ?? []
        const ownMemoIds = new Set(existingMemos.map((memo) => memo.id))
        const openActionItems = fetchedData.openActionItems.filter((memo) => !ownMemoIds.has(memo.id))

        // Nothing the classifier is shown has moved since the last pass, so it
        // would be asked an identical question. The accumulator re-queues on
        // every `conversation:updated`, including completeness and summary
        // changes that carry no new content.
        const fingerprint = classificationFingerprint(conversation, messagesArray, existingMemos, openActionItems)
        if (item.classifiedFingerprint === fingerprint) {
          logger.debug(
            { conversationId: conversation.id },
            "Conversation unchanged since last classification — skipping"
          )
          continue
        }

        // First user message author's timezone, used to anchor relative dates in
        // memos and to render existing-memo timestamps for the classifier.
        const firstUserMsg = messagesArray.find((m) => m.authorType === "user")
        const authorTimezone = firstUserMsg
          ? (fetchedData.authorTimezones.get(firstUserMsg.authorId) ?? undefined)
          : undefined

        // Unread messages left past the window: the next batch reads on from here.
        if (!window.complete) deferredItemIds.add(item.id)
        classifiedReads.set(item.id, {
          id: item.id,
          fingerprint: window.complete ? fingerprint : null,
          readThrough: window.readThrough,
        })

        // AI call (no connection held)
        const classification = await this.classifier.classifyConversation(
          conversation,
          formattedMessages,
          existingMemos,
          openActionItems,
          { workspaceId, authorTimezone }
        )

        // Settling an open item reaches the memorizer on its own: the memorizer
        // is shown that item and retires it, whether or not the conversation
        // holds a memo of its own.
        const settles = classification.settlesOpenActionItem

        if (!classification.isKnowledgeWorthy && !settles) {
          this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "not_worthy")
          continue
        }

        if (!settles && classification.confidence != null && classification.confidence < MEMO_GEM_CONFIDENCE_FLOOR) {
          this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "low_confidence", {
            confidence: classification.confidence,
          })
          continue
        }

        // Existing memos that the classifier judged unchanged: leave them as-is.
        if (existingMemos.length > 0 && !classification.shouldReviseExisting && !settles) {
          this.recordCaptureOutcome({ workspaceId, streamId, conversationId: conversation.id }, "unchanged")
          continue
        }

        const isRevision = existingMemos.length > 0

        // The memorizer can only retire a memo it is shown, and the stream's
        // newest memos miss an older one this conversation revises. Keeps the
        // tail: a long conversation's latest messages carry the revision.
        // Below the limit the newest memos are every memo, so nothing is missing.
        let nearest: Memo[] = []
        if (fetchedData.existingMemos.length >= MEMORY_CONTEXT_LIMIT) {
          // Attachment-only messages have no text, and embedding rejects an empty input.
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
            // Earlier attempts retry the item; the last captures against the newest twenty rather than dropping the conversation.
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
        // The item the classifier saw settled has to be in front of the memorizer to be retired.
        for (const memo of [...nearest, ...(settles ? openActionItems : [])]) {
          if (shownIds.has(memo.id)) continue
          shownIds.add(memo.id)
          memoryContext.push(memo)
        }
        // First snapshot wins: a later conversation may see a newer edit, and
        // recording that version would let this one retire text it never saw.
        for (const memo of memoryContext) if (!shownContextMemos.has(memo.id)) shownContextMemos.set(memo.id, memo)

        const participants = conversation.participantIds.flatMap((id) => {
          const name = fetchedData.userNames.get(id)
          return name === undefined ? [] : [{ id, name }]
        })

        // A conversation yields a set of single-topic memos. On revision the
        // memorizer sees the existing memos and emits only what is new or changed;
        // existing memos are left untouched (no supersession, no linking yet).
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

        // Embed all abstracts in one batched call rather than per memo (INV-35/37).
        const embeddings = await this.embeddingService.embedBatch(
          contents.map((c) => c.abstract),
          { workspaceId, functionId: "memo-embedding" }
        )
        // Fail loudly rather than silently storing an undefined embedding (INV-11).
        if (embeddings.length !== contents.length) {
          throw new Error(
            `Embedding count mismatch for conversation ${conversation.id}: expected ${contents.length}, got ${embeddings.length}`
          )
        }

        for (let i = 0; i < contents.length; i++) {
          const content = contents[i]

          // Build the candidate; the cross-conversation dedup decision happens
          // in the insert transaction under a per-stream lock (see below), where
          // it can see both committed and same-batch rows authoritatively.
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
        // Unrecorded, so the retry asks the model again over the same window
        // instead of skipping the conversation as unchanged.
        classifiedReads.delete(item.id)
        deferredItemIds.delete(item.id)
        // Blocked by a spend limit: retried once spend allows, with no cap.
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

    // Save all results in one transaction so the memo rows, their outbox
    // events, and the memos:captured timeline events commit atomically.
    const deferredInSave = new Set<string>()
    const saveBatch = async (client: PoolClient): Promise<boolean> => {
      memosDeduped = 0
      // Switched off while the model calls ran: save nothing. Share-locked so
      // the switch can't commit between this read and the memo writes (INV-20).
      // The stream row is locked before the save lock below, the order
      // save_memo takes them in, so the two can't deadlock.
      const memoryOn = isMemoryAutomationOn(await StreamRepository.findByIdForShare(client, workspaceId, streamId))

      // Serialize batches for this stream so a concurrent batch can't read the
      // dedup gate and insert the same memo in the window before this one
      // commits (INV-20). Transaction-scoped: released on commit/rollback.
      await MemoRepository.lockStreamSaves(client, streamId)

      // Outlived its claim and another batch took the stream over: that batch
      // owns these items now.
      if (!(await StreamStateRepository.holdsBatchClaim(client, workspaceId, streamId, claimToken))) return false

      // A conversation whose window was edited or deleted while the model ran
      // was judged on text that is gone, so it writes nothing and is read again;
      // the edit or deletion requeues it. Its read here is left unrecorded, so a
      // deletion handled before this commit keeps its cleared watermark. Memo
      // sources lie inside the window.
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
      // Copies: a save that runs again must not see what the previous run set on them.
      const sourced = memoryOn
        ? memosToCreate
            .filter((m) => !m.sourceConversationId || !heldBack(m.sourceConversationId))
            .map((m) => ({ ...m }))
        : []

      // A memo edited while the model ran was judged on its old text, so
      // retiring it would discard the edit. A conversation that could retire
      // one is re-run against the edit instead. Row-locked so no edit lands
      // between this check and the supersede below (INV-20).
      // A memo read twice can have been edited between the reads, and each
      // model saw its own read. The oldest version stands for all of them, so a
      // conversation shown the older text never retires the newer.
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
      // Oldest knowledge first, so a retirement chain below runs in the order
      // the knowledge was said, whatever order the conversations were queued in.
      const newestSourceAt = (memo: MemoToCreate) =>
        Math.max(...memo.sourceMessageIds.map((id) => sources.get(id)?.createdAt.getTime() ?? 0))
      const savable = sourced
        .filter((m) => !m.sourceConversationId || !editedConversationIds.has(m.sourceConversationId))
        .sort((a, b) => newestSourceAt(a) - newestSourceAt(b))

      const createdMemos: MemoToCreate[] = []
      const wroteConversationIds = new Set<string>()
      // Every memo in the batch saw the stream as it was before the batch, so
      // a later conversation reversing the same memo cites it after a
      // batch-mate already retired it. Following the retirement chain makes it
      // retire that batch-mate instead of deduping against it. Memos from one
      // conversation never chain: they are siblings, not successive versions.
      // A memo several batch-mates retired has no single successor to follow,
      // so the chain stops there.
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
      // A memo dropped as a duplicate retires what it cites in favour of a memo
      // found by embedding distance, which no model was shown and whose version
      // nobody locked, so a batch-mate's citation does not follow it there. That
      // conversation is saved again without it and read again next batch, when
      // the duplicate is among the memos the models are shown.
      const retiredAsDuplicateBy = new Map<string, string | undefined>()
      const deferIfRetiredAsDuplicate = (ids: string[], conversationId: string | undefined) => {
        if (!conversationId) return
        const stranded = ids.some(
          (id) => retiredAsDuplicateBy.has(id) && retiredAsDuplicateBy.get(id) !== conversationId
        )
        if (stranded) throw new ConversationDeferredInSaveError(conversationId)
      }
      for (const memoData of savable) {
        // Authoritative dedup (INV-20): under the lock this sees committed
        // memos from other batches AND survivors already inserted earlier in
        // this same transaction (uncommitted rows are visible to it), so it
        // subsumes the in-batch check. Same-conversation repeats are gated
        // here too — the revision prompt alone demonstrably re-emits
        // near-identical memos when a conversation is re-processed.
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

        // A memo this one explicitly retires is never its dedup blocker: a
        // correction of an inverted conclusion shares nearly all its text with
        // the memo it corrects, so the pair can embed inside the dedup
        // distance — dropping the correction would leave the wrong memo
        // standing (the July 2026 incident shape).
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
          // The reversed memos still retire even though the correction itself
          // is redundant — the duplicate already carries the corrected
          // knowledge, so dropping the insert loses nothing, but leaving the
          // cited memos active would keep a contradiction standing.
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

        // Explicit supersession first: the memorizer names the memos whose
        // conclusion this one reverses or replaces (ids pre-validated against
        // the stream memos it was shown, so a reversal in a later conversation
        // retires the earlier one). Embedding distance cannot catch a reversal
        // — "chose X" and "chose Y" embed far apart — so the model's citation
        // is authoritative. The embedding check below still runs for
        // unflagged paraphrase re-captures.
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
          logger.info(
            {
              conversationId: memoData.sourceConversationId,
              memoId: memoData.id,
              supersededIds: explicitSupersedeIds,
            },
            "Revised memo explicitly superseded reversed prior capture(s)"
          )
        }

        // Same-conversation supersession: a revised capture of a topic
        // replaces the conversation's earlier memo on it (paraphrases in the
        // dedup–supersede band would otherwise stack forever — the observed
        // prod failure). Nearest old memo becomes the parent; all matches are
        // retired. Batch-mates are excluded so two new memos can't supersede
        // each other. Only memos locked and version-checked above may retire:
        // one restored from the archive while the model ran was never shown
        // to it, and unarchive leaves its card_version unchanged.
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

        // The row keeps the sources of the memos it replaces, after its own,
        // so the messages behind a claim stay reachable through the memo that
        // restates it. Only memos this batch retired pass sources on, whichever
        // of its memos got there first: one a deletion or an archive retired
        // earlier may have lost its sources. The capture event and landmark
        // below cite only this conversation's messages.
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

      // An action item whose work is done or dropped leaves with no successor,
      // under the guards a reversal runs: locked and version-checked above, and
      // retired only by a conversation at least as new as the memo.
      for (const retirement of retirements) {
        if (editedConversationIds.has(retirement.conversationId)) continue
        // A batch-mate that handed the item on holds the work now, so its memo is what retires.
        // A durable memo that replaced the item never retires this way.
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
        const retiredIds = await MemoRepository.markSuperseded(
          client,
          workspaceId,
          retirable,
          `Action item done or dropped in conversation ${retirement.conversationId}`,
          null
        )
        if (retiredIds.length === 0) continue
        wroteConversationIds.add(retirement.conversationId)
        const retired = await MemoRepository.findByIdsInWorkspace(client, workspaceId, retiredIds)
        await publishSharedMemoChanges(client, [...retired.values()])
        logger.info(
          { conversationId: retirement.conversationId, retiredIds },
          "Retired action items whose work is done or dropped"
        )
      }

      // Memory capture is visible in situ (INV-69): one broadcast timeline
      // event per conversation that yielded memos, in the same transaction as
      // the memo rows. Per-stream debouncing means these land just after the
      // conversations they were extracted from.
      const memosByConversation = new Map<string, MemoToCreate[]>()
      for (const memo of createdMemos) {
        if (!memo.sourceConversationId) {
          // Conversation-type memos always carry sourceConversationId; a miss
          // here is a data bug worth surfacing, not silently skipping (INV-11).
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
      if (memosByConversation.size > 0) {
        logger.info(
          { workspaceId, streamId, conversations: memosByConversation.size, captureEvents: memosByConversation.size },
          "memos:captured timeline events inserted"
        )
      }

      // Mark processed items (excluding deferred ones that need retry).
      // Deferred items stay unprocessed and are retried on the next batch check
      // cycle (~30s quiet interval, not 5-min cap) since last_activity_at is
      // already older than the quiet threshold.
      // Written before markProcessed so a conversation that reached the model
      // this pass can be recognised as unchanged on the next one.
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

      // Last, after every other lock this transaction takes, and never waiting:
      // an edit holding a window message while it waits on a lock held here
      // shows up as a skipped row, so the two cannot deadlock. An edit after
      // this waits for the commit, and its event requeues the conversation.
      const held = await MessageRepository.shareLockRevisionsSkipLocked(
        client,
        workspaceId,
        [...wroteConversationIds].flatMap((id) => windowOf(id).map((m) => m.id))
      )
      const changed = [...wroteConversationIds].filter((id) => windowChanged(id, (messageId) => held.get(messageId)))
      if (changed.length > 0) throw new ConversationMessagesChangedError(changed)
      return true
    }
    // Each run holds back one more conversation, so this ends.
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

  /**
   * Explicit persona memo write (`save_memo`, roadmap 6.2). Reuses the pipeline's
   * embedding + dedup + capture-event machinery (INV-35, no parallel write path):
   * embed the abstract, then in one transaction take the per-stream lock, drop a
   * near-duplicate, insert the memo with `authored_by_kind: 'agent'` + session
   * provenance, and append the `memos:captured` broadcast event (INV-69 — agent
   * writes are visible in situ too). The embed runs before the transaction so no
   * connection is held across the AI call (INV-41).
   */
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

    // A message source is required so the row satisfies `memo_type_source`
    // (memo_type 'message' ⇒ source_message_id NOT NULL). The tool enforces ≥1,
    // but guard here too rather than let a constraint violation surface as a 500.
    if (sourceMessageIds.length === 0) {
      return { ok: false, reason: "no_source_messages" }
    }

    const [embedding] = await this.embeddingService.embedBatch([abstract], {
      workspaceId,
      functionId: "memo-embedding",
    })
    if (!embedding) {
      // Fail loudly rather than store a memo with no embedding (INV-11) — it
      // would be invisible to semantic retrieval.
      throw new Error(`Embedding failed for save_memo in stream ${streamId}`)
    }

    const newMemoId = memoId()

    return withTransaction(this.pool, async (client) => {
      if (principal) {
        await this.host.writes.assertWritable(client, { workspaceId, streamId, principal })
      }

      // Resolves the root so a thread-backed save inherits the scratchpad tier.
      const natural = await resolveMemoScopeForStreamId(client, workspaceId, streamId)

      // Serialize against the passive batch, other saves and source deletions
      // in this root (same lock key) before the sources are read, so neither the
      // dedup gate nor a source's liveness can be read stale (INV-20).
      await MemoRepository.lockStreamSaves(client, natural.rootStreamId)

      // Resolve the cited source messages scoped to the turn's own stream family
      // (INV-8/INV-62): `sourceMessageIds` is LLM-supplied, so an id outside this
      // family — another workspace, an inaccessible stream, or a broader stream
      // than the one the agent is working in — must never be persisted as
      // `source_message_id` (it would widen the memo's inherited retrieval access
      // beyond the producing stream) or fold its author into `participant_ids`.
      // Only the ids that resolve within the family survive.
      const sourceMessages = await MessageRepository.findByIdsInStreams(
        client,
        workspaceId,
        sourceMessageIds,
        sourceStreamIds
      )
      const resolvedSourceIds = sourceMessageIds.filter((id) => sourceMessages.has(id))
      if (resolvedSourceIds.length === 0) {
        // No cited id belongs to the turn's stream — no valid anchor, so don't
        // invent one (would violate the CHECK / mis-scope the memo).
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

      // Resolve the memo's visibility tier (roadmap 6.4). Default to the save
      // stream's natural tier (private scratchpad → the owner's private tier),
      // matching passive extraction; an explicit tool `scope` overrides. A `user`
      // override needs an invoking human to own it — with none, fall back to the
      // natural tier rather than mint an ownerless (CHECK-violating) user memo.
      let resolvedScope = natural.scope
      let resolvedScopeUserId = natural.scopeUserId
      if (scopeOverride === MemoScopes.WORKSPACE) {
        // Aside content never lands workspace-scoped: the tool's LLM-supplied
        // override downgrades to the aside's natural user tier, and the result
        // reports the scope it actually landed in.
        const root = await StreamRepository.findById(client, workspaceId, natural.rootStreamId)
        if (root?.type !== StreamTypes.ASIDE) {
          resolvedScope = MemoScopes.WORKSPACE
          resolvedScopeUserId = null
        }
      } else if (scopeOverride === MemoScopes.USER && invokingUserId) {
        resolvedScope = MemoScopes.USER
        resolvedScopeUserId = invokingUserId
      }

      // A `user`-scoped memo is private to one owner, but the `memos:captured`
      // timeline event is a per-stream broadcast to every member (STREAM_SCOPED_EVENTS),
      // carrying the memo title. When save_memo files privately (`user`) into a
      // stream whose audience is WIDER than that owner — i.e. the stream's natural
      // tier isn't itself owner-private — broadcasting would announce the private
      // memo's title to the whole channel, defeating the tier. Suppress the capture
      // event there. Passive/reflective capture never hit this: they only produce
      // `user` scope in a private scratchpad, whose audience already equals the owner.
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

      // Visible in situ (INV-69): one broadcast timeline event on the stream the
      // agent saved from, same transaction as the memo row. Carries the source
      // message's own conversation so the board card and the conversation panel
      // can place the row (both match on `conversationId`). Skipped for a private
      // save into a shared stream (would leak the title, see above).
      if (!captureLeaksToStream) {
        const sourceConversation = await ConversationRepository.findPrimaryByMessageId(
          client,
          workspaceId,
          resolvedSourceIds[0]
        )
        // The same suppression covers the host's stream-scoped projections of the
        // capture: they denormalize the memo title where every member can read it.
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

  /**
   * Distil a completed session's digest into ≤{@link MEMO_REFLECTIVE_MAX_MEMOS}
   * agent memos (roadmap 6.3). Same three-phase shape as the batch (read context /
   * AI / save) so no connection is held across the classifier, memorizer, or
   * embed calls (INV-41). Reuses the classifier + memorizer + dedup + capture
   * machinery — a second caller, not a second pipeline (INV-35). The memos anchor
   * to the session's own in-stream message, so they are message-sourced and their
   * retrieval access is exactly the producing stream's (INV-8/INV-62), never wider.
   */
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

    // Phase 1: read the stream's memo context (single connection, no AI held).
    const context = await withClient(this.pool, async (client) => {
      // A reflective memo inherits the session stream's visibility tier — research
      // residue in a private scratchpad is the owner's private tier (roadmap 6.4),
      // consistent with the passive extractor. Resolves the root first so a
      // thread-backed session still inherits the scratchpad tier. The model sees
      // only memos in that tier.
      const memoScope = await resolveMemoScopeForStreamId(client, workspaceId, streamId)
      const existingMemos = await MemoRepository.findByStream(client, this.host, workspaceId, streamId, {
        scopeUserId: memoScope.scopeUserId,
        audiences: [memorizerAudience(memoScope)],
        status: MemoStatuses.ACTIVE,
        limit: MEMORY_CONTEXT_LIMIT,
      })
      const existingTags = await MemoRepository.getAllTags(client, this.host, workspaceId, memoScope)
      // Only the explicit workspace setting is honored here (no participant-locale
      // fallback): a session's participants are usually just the invoking user, too
      // thin a sample to infer a canonical language from.
      const settingLanguage = await this.host.context.memoLanguage(client, workspaceId)
      const memoLanguage =
        typeof settingLanguage === "string" && settingLanguage.trim().length > 0 ? settingLanguage.trim() : undefined
      // Only research from the anchor's root becomes a source: a source's
      // deletion retires the memo, and the memo's readers can open it.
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

    // Phase 2: classify the digest. topicSummary is null — the digest's own
    // "Trigger / researched / replied" sections carry the framing, and a session
    // has no conversation topic.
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

    // Phase 3: memorize. `content: []` — every reflective memo shares the sources
    // resolved in phase 1, so there is no per-memo source resolution.
    // `supersedesMemoIds` and `retiresMemoIds` are ignored: an agent's reflection
    // never retires a memo; a human reversal lands through the conversation batch instead.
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

    // Phase 4: save under the same per-root lock the batch/save_memo and source
    // deletions use, so neither the dedup gate nor a source's liveness can be
    // read stale (INV-20). Memo rows, their outbox events, and the
    // memos:captured timeline event commit atomically (INV-7/62).
    return withTransaction(this.pool, async (client) => {
      // Memory switched off while the model calls ran: save nothing. Same
      // share-locked gate and lock order as the passive batch.
      const root = await StreamRepository.findByIdForShare(client, workspaceId, context.memoScope.rootStreamId)
      if (!isMemoryAutomationOn(root)) {
        logger.info({ sessionId, streamId }, "reflective capture — memory switched off before save")
        return { classified: true, captured: 0, deduped: 0 }
      }

      await MemoRepository.lockStreamSaves(client, context.memoScope.rootStreamId)

      // A source deleted while the model calls ran: the memos were written from
      // it, so dropping only the citation would keep its content.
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

        // Dedup against committed stream memos AND survivors inserted earlier in
        // this transaction (a second near-identical reflective memo is dropped).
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
        // Visible in situ (INV-69): one broadcast timeline event on the session's
        // stream, carrying the anchor message's conversation so the row can be
        // placed on the board card and in the conversation panel. The event and
        // its landmark carry only the anchor: cited research can sit in threads
        // or other conversations, where clients would misplace the row.
        const anchorConversation = await ConversationRepository.findPrimaryByMessageId(
          client,
          workspaceId,
          anchorMessageId
        )
        // Same transaction as the memo rows (INV-7): the client derives a memo row
        // from every memos:captured broadcast, so a capture without its
        // projection row leaves a pending row no server page reconciles.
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
