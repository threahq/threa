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

function fillPrompt(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (placeholder, key: string) => values[key] ?? placeholder)
}

const dueAtSchema = z.iso.datetime({ offset: true })

function parseDueAt(value: string | null | undefined): Date | null {
  if (!value || !dueAtSchema.safeParse(value).success) return null
  const instant = new Date(value)
  return Number.isNaN(instant.getTime()) ? null : instant
}

function clampMemoCount<T extends { knowledgeType: KnowledgeType }>(memos: T[]): T[] {
  if (memos.length <= MEMO_MAX_PER_CONVERSATION) return memos
  const isActionItem = (memo: T) => memo.knowledgeType === KnowledgeTypes.ACTION_ITEM
  return [...memos.filter((m) => !isActionItem(m)), ...memos.filter(isActionItem)].slice(0, MEMO_MAX_PER_CONVERSATION)
}

export function resolveSourceMessageIds(citedIds: string[], messages: Pick<Message, "id" | "createdAt">[]): string[] {
  const present = new Set(messages.map((m) => m.id))
  const valid = citedIds.filter((id) => present.has(id))
  if (valid.length > 0) return valid
  if (messages.length === 0) return []
  const mostRecent = messages.reduce((a, b) => (b.createdAt > a.createdAt ? b : a))
  return [mostRecent.id]
}

export interface MemoContent {
  title: string
  abstract: string
  knowledgeType: KnowledgeType
  keyPoints: string[]
  tags: string[]
  sourceMessageIds: string[]
  supersedesMemoIds: string[]
  ownerUserId: string | null
  dueAt: Date | null
}

export interface MemoParticipant {
  id: string
  name: string
}

export interface MemoSet {
  memos: MemoContent[]
  retiresMemoIds: string[]
}

export interface MemorizerContext {
  memoryContext: ShownMemo[]
  content: Message | Message[]
  existingMemos?: Memo[]
  existingTags?: string[]
  workspaceId: string
  streamId?: string
  conversationId?: string
  authorTimezone?: string
  memoLanguage?: string | null
  participants?: MemoParticipant[]
  now: Date
}

export type ConversationMemorizer = Pick<Memorizer, "memorizeConversation" | "reviseMemo">

export class Memorizer {
  constructor(
    private ai: AI,
    private configResolver: ConfigResolver,
    private messageFormatter: MessageFormatter
  ) {}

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
    const handedOn = new Set(value.memos.flatMap((memo) => memo.supersedesMemoIds ?? []))
    const retiresMemoIds = [...new Set(value.retiresMemoIds ?? [])].filter(
      (id) => actionItemOwners.has(id) && !handedOn.has(id)
    )
    return { memos, retiresMemoIds }
  }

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
