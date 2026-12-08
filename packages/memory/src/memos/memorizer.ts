import { z } from "zod"
import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { KnowledgeTypes, type KnowledgeType } from "@threahq/types"
import type { RecordMessage as Message } from "@threahq/record"
import { MEMORY_COMPONENT_PATHS as COMPONENT_PATHS } from "../config-paths"
import { MessageFormatter } from "../message-formatter"
import type { Memo } from "./repository"
import {
  memoSetSchema,
  getMemorizerSystemPrompt,
  MEMORIZER_CONVERSATION_PROMPT,
  MEMORIZER_REVISION_PROMPT,
  MEMORIZER_EXISTING_TAGS_TEMPLATE,
  MEMO_GENERATED_KEY_POINTS_MAX,
  MEMO_GENERATED_TAGS_MAX,
  MEMO_MAX_PER_CONVERSATION,
  MEMO_TITLE_MAX_CHARS,
} from "./config"

type ShownMemo = Pick<Memo, "id" | "title" | "abstract" | "keyPoints" | "knowledgeType" | "ownerUserId">

// Ids are rendered so a reversal can name the memo it retires (supersedesMemoIds), types so a
// finished action item can be named in retiresMemoIds, owners so a hand-on can keep an owner who
// is not in this conversation, and key points so the memo replacing one can restate every claim
// the conversation left standing.
function formatMemoList(memos: ShownMemo[]): string {
  return memos
    .map((m, i) =>
      [
        `${i + 1}. [${m.id}] (${m.knowledgeType}${m.ownerUserId ? `, owner: ${m.ownerUserId}` : ""}) ${m.title}`,
        `   ${m.abstract}`,
        ...m.keyPoints.map((point) => `   - ${point}`),
      ].join("\n")
    )
    .join("\n")
}

function formatParticipants(participants: MemoParticipant[] | undefined): string {
  return participants?.length ? participants.map((p) => `- ${p.name} (id: ${p.id})`).join("\n") : "None listed."
}

/** One pass with a function replacer: a value is never read for `$` patterns or scanned for a later placeholder. */
function fillPrompt(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (placeholder, key: string) => values[key] ?? placeholder)
}

const dueAtSchema = z.iso.datetime({ offset: true })

/** The model resolves the date; code only checks it names a real instant, and drops anything else rather than guess. */
function parseDueAt(value: string | null | undefined): Date | null {
  if (!value || !dueAtSchema.safeParse(value).success) return null
  const instant = new Date(value)
  return Number.isNaN(instant.getTime()) ? null : instant
}

/** Over the cap, durable knowledge keeps its place before action items. */
function clampMemoCount<T extends { knowledgeType: KnowledgeType }>(memos: T[]): T[] {
  if (memos.length <= MEMO_MAX_PER_CONVERSATION) return memos
  const isActionItem = (memo: T) => memo.knowledgeType === KnowledgeTypes.ACTION_ITEM
  return [...memos.filter((m) => !isActionItem(m)), ...memos.filter(isActionItem)].slice(0, MEMO_MAX_PER_CONVERSATION)
}

/**
 * Resolve the model's cited source messages against the messages it was actually
 * shown. Invented ids are dropped. If nothing valid remains, anchor to the single
 * most-recent message (by createdAt) rather than the whole conversation: a memo
 * smeared across every message mis-attributes one topic to an entire multi-topic
 * exchange, which is the wrong-attribution footgun this guards. `messages` order
 * is not guaranteed chronological (findByIds returns a Map), so pick by timestamp.
 */
export function resolveSourceMessageIds(citedIds: string[], messages: Pick<Message, "id" | "createdAt">[]): string[] {
  const present = new Set(messages.map((m) => m.id))
  const valid = citedIds.filter((id) => present.has(id))
  if (valid.length > 0) return valid
  if (messages.length === 0) return []
  const mostRecent = messages.reduce((a, b) => (b.createdAt > a.createdAt ? b : a))
  return [mostRecent.id]
}

/** A single single-topic memo whose abstract is self-contained and can stand alone (GAM paper). */
export interface MemoContent {
  title: string
  abstract: string
  knowledgeType: KnowledgeType
  keyPoints: string[]
  tags: string[]
  sourceMessageIds: string[]
  /**
   * Existing memos this memo explicitly retires (a reversed/replaced
   * conclusion). Validated against the memos the model was shown — embedding
   * distance can't catch a reversal ("chose X" vs "chose Y" embed far apart),
   * so the model names the retired memo directly.
   */
  supersedesMemoIds: string[]
  /**
   * Who the model named as owing this action item: a participant, or the owner of an action item this memo
   * supersedes. Null on every other type.
   */
  ownerUserId: string | null
  /** When this action item is due, as the model resolved it; null when unstated, unparseable, or another type. */
  dueAt: Date | null
}

export interface MemoParticipant {
  id: string
  name: string
}

export interface MemoSet {
  memos: MemoContent[]
  /**
   * Shown `action_item` memos whose work the conversation shows done or
   * dropped, with no successor. Validated against the memos the model was
   * shown and their type, so durable knowledge can never be retired this way.
   */
  retiresMemoIds: string[]
}

export interface MemorizerContext {
  /** The stream's active memos: vocabulary context, and what a reversal may retire. */
  memoryContext: ShownMemo[]
  content: Message | Message[]
  /** Active memos already attached to this conversation (for the regenerate-on-revision path). */
  existingMemos?: Memo[]
  existingTags?: string[]
  /** Required for AI cost attribution */
  workspaceId: string
  /**
   * Stream whose conversation is being memorized — threaded as a `disclose`
   * subject ref (design §7.3). Explicit because reflective capture passes
   * `content: []` (its source is the session anchor, not per-message ids), so
   * the ref cannot be derived from the messages.
   */
  streamId?: string
  /** Conversation whose messages are being memorized — threaded as a `disclose` subject ref (design §7.3). */
  conversationId?: string
  /** Author's timezone for date anchoring (IANA identifier, e.g., "America/New_York") */
  authorTimezone?: string
  /**
   * Canonical language for every memo (language name or BCP-47 tag). When set,
   * memos are written in this language regardless of the conversation's; when
   * omitted, memos follow the conversation's language.
   */
  memoLanguage?: string | null
  /** The conversation's human participants: who an action item may name as its owner, besides the owner it takes over. */
  participants?: MemoParticipant[]
  now: Date
}

/** What the memo service depends on, so a host can memorize without a model. */
export type ConversationMemorizer = Pick<Memorizer, "memorizeConversation" | "reviseMemo">

export class Memorizer {
  constructor(
    private ai: AI,
    private configResolver: ConfigResolver,
    private messageFormatter: MessageFormatter
  ) {}

  /**
   * Extract the set of single-topic memos worth remembering from a conversation.
   * Returns one memo per distinct topic; an empty array means nothing was worth keeping.
   */
  async memorizeConversation(formattedMessages: string, context: MemorizerContext): Promise<MemoSet> {
    const prompt = fillPrompt(MEMORIZER_CONVERSATION_PROMPT, {
      MEMORY_CONTEXT: this.formatMemoryContext(context),
      PARTICIPANTS: formatParticipants(context.participants),
      MESSAGES: formattedMessages,
      EXISTING_TAGS_SECTION: this.formatExistingTags(context),
    })

    return this.generateMemoSet(prompt, context, formattedMessages, {
      functionId: "memorize-conversation",
    })
  }

  /**
   * Memorize a conversation that already has memos: emit only the topics that are
   * new or changed since them. Existing memos are passed as context so unchanged
   * topics are not re-emitted; they are left untouched (additive, no supersession).
   */
  async reviseMemo(formattedMessages: string, context: MemorizerContext): Promise<MemoSet> {
    const existingMemos = context.existingMemos ?? []

    const prompt = fillPrompt(MEMORIZER_REVISION_PROMPT, {
      MEMORY_CONTEXT: this.formatMemoryContext(context),
      EXISTING_MEMOS: this.formatExistingMemos(existingMemos),
      PARTICIPANTS: formatParticipants(context.participants),
      MESSAGES: formattedMessages,
      EXISTING_TAGS_SECTION: this.formatExistingTags(context),
    })

    return this.generateMemoSet(prompt, context, formattedMessages, {
      functionId: "revise-memo",
      metadata: { existingMemoCount: existingMemos.length },
    })
  }

  private async generateMemoSet(
    prompt: string,
    context: MemorizerContext,
    formattedMessages: string,
    telemetry: { functionId: string; metadata?: Record<string, unknown> }
  ): Promise<MemoSet> {
    const config = await this.configResolver.resolve(COMPONENT_PATHS.MEMO_MEMORIZER)
    const messages = context.content as Message[]
    const messageCount = formattedMessages.split("<message").length - 1
    const shown = [...context.memoryContext, ...(context.existingMemos ?? [])]
    const validSupersedeIds = new Set(shown.map((m) => m.id))
    const actionItemOwners = new Map(
      shown.filter((m) => m.knowledgeType === KnowledgeTypes.ACTION_ITEM).map((m) => [m.id, m.ownerUserId])
    )
    const participantIds = new Set((context.participants ?? []).map((p) => p.id))

    const { value } = await this.ai.generateObject({
      model: config.modelId,
      schema: memoSetSchema,
      messages: [
        {
          role: "system",
          content: getMemorizerSystemPrompt(context.authorTimezone, context.memoLanguage, context.now),
        },
        { role: "user", content: prompt },
      ],
      temperature: config.temperature,
      telemetry: {
        functionId: telemetry.functionId,
        metadata: { messageCount, ...telemetry.metadata, subjectRefs: this.buildSubjectRefs(context, messages) },
      },
      context: { workspaceId: context.workspaceId, origin: "system" },
    })

    const memos = clampMemoCount(value.memos).map((memo): MemoContent => {
      const isActionItem = memo.knowledgeType === KnowledgeTypes.ACTION_ITEM
      const supersedesMemoIds = (memo.supersedesMemoIds ?? []).filter((id) => validSupersedeIds.has(id))
      const eligibleOwners = new Set([
        ...participantIds,
        ...supersedesMemoIds.flatMap((id) => actionItemOwners.get(id) ?? []),
      ])
      return {
        title: memo.title.slice(0, MEMO_TITLE_MAX_CHARS),
        abstract: memo.abstract,
        knowledgeType: memo.knowledgeType,
        keyPoints: memo.keyPoints.slice(0, MEMO_GENERATED_KEY_POINTS_MAX),
        tags: memo.tags.slice(0, MEMO_GENERATED_TAGS_MAX),
        sourceMessageIds: resolveSourceMessageIds(memo.sourceMessageIds, messages),
        supersedesMemoIds,
        ownerUserId: isActionItem && memo.ownerUserId && eligibleOwners.has(memo.ownerUserId) ? memo.ownerUserId : null,
        dueAt: isActionItem ? parseDueAt(memo.dueAt) : null,
      }
    })
    // A memo that supersedes an action item hands it on; that successor link wins over a bare retirement,
    // even when the memo cap dropped the successor.
    const handedOn = new Set(value.memos.flatMap((memo) => memo.supersedesMemoIds ?? []))
    const retiresMemoIds = [...new Set(value.retiresMemoIds ?? [])].filter(
      (id) => actionItemOwners.has(id) && !handedOn.has(id)
    )
    return { memos, retiresMemoIds }
  }

  /**
   * Subject refs for the egress's `disclose` row: the conversation's stream (all
   * messages in a conversation share it) plus the conversation id when scoped, so
   * breach queries can link this egress back to the data subject (design §7.3).
   */
  private buildSubjectRefs(context: MemorizerContext, messages: Message[]): { type: string; id: string }[] {
    const refs: { type: string; id: string }[] = []
    const streamId = context.streamId ?? messages[0]?.streamId
    if (streamId) refs.push({ type: "stream", id: streamId })
    if (context.conversationId) refs.push({ type: "conversation", id: context.conversationId })
    return refs
  }

  private formatMemoryContext(context: MemorizerContext): string {
    return context.memoryContext.length > 0
      ? formatMemoList(context.memoryContext)
      : "No prior memos in this stream yet."
  }

  private formatExistingMemos(existingMemos: Memo[]): string {
    return existingMemos.length > 0 ? formatMemoList(existingMemos) : "None."
  }

  private formatExistingTags(context: MemorizerContext): string {
    return context.existingTags?.length
      ? fillPrompt(MEMORIZER_EXISTING_TAGS_TEMPLATE, { TAGS: context.existingTags.join(", ") })
      : ""
  }
}
