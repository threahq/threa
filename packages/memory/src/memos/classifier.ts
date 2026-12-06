import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { MEMORY_COMPONENT_PATHS as COMPONENT_PATHS } from "../config-paths"
import { MessageFormatter } from "../message-formatter"
import type { Conversation } from "../conversations/repository"
import type { Memo } from "./repository"
import {
  conversationClassificationSchema,
  conversationClassificationWithOpenItemsSchema,
  CLASSIFIER_CONVERSATION_SYSTEM_PROMPT,
  CLASSIFIER_CONVERSATION_PROMPT,
  CLASSIFIER_EXISTING_MEMO_TEMPLATE,
  CLASSIFIER_OPEN_ACTION_ITEMS_TEMPLATE,
} from "./config"
import { formatDate } from "@threahq/backend-common"
import { memoRepair } from "./repair"

export interface ClassifierContext {
  workspaceId: string
  /** Author's timezone for rendering memo timestamps (IANA identifier, e.g., "America/New_York") */
  authorTimezone?: string
}

/**
 * The only conversation fields the classifier prompt reads. Narrowed from the
 * full `Conversation` so a non-conversation caller — the reflective session
 * capture (roadmap 6.3), which has a session digest but no conversation row —
 * can drive the same classifier without fabricating an entire `Conversation`.
 */
export type ClassifiableConversation = Pick<Conversation, "id" | "topicSummary" | "participantIds">

export interface ConversationClassification {
  isKnowledgeWorthy: boolean
  shouldReviseExisting: boolean
  revisionReason: string | null
  confidence: number
  /** Whether the conversation settles one of the stream's open action items it was shown; false when none were. */
  settlesOpenActionItem: boolean
}

/** What the memo service depends on, so the path can be chosen per workspace. */
export interface ConversationClassifier {
  /**
   * `openActionItems` are the stream's active action items from other
   * conversations. With none, the prompt is exactly the one without them.
   */
  classifyConversation(
    conversation: ClassifiableConversation,
    formattedMessages: string,
    existingMemos: Memo[],
    openActionItems: Memo[],
    context: ClassifierContext
  ): Promise<ConversationClassification>
}

export class MemoClassifier implements ConversationClassifier {
  constructor(
    private ai: AI,
    private configResolver: ConfigResolver,
    private messageFormatter: MessageFormatter
  ) {}

  async classifyConversation(
    conversation: ClassifiableConversation,
    formattedMessages: string,
    existingMemos: Memo[],
    openActionItems: Memo[],
    context: ClassifierContext
  ): Promise<ConversationClassification> {
    const config = await this.configResolver.resolve(COMPONENT_PATHS.MEMO_CLASSIFIER)

    const tz = context.authorTimezone ?? "UTC"
    const existingMemoSection =
      existingMemos.length > 0
        ? CLASSIFIER_EXISTING_MEMO_TEMPLATE.replace(
            "{{MEMOS}}",
            existingMemos
              .map((m, i) => {
                const asOf = m.latestSourceAt ? ` (as of ${formatDate(m.latestSourceAt, tz, "YYYY-MM-DD")})` : ""
                return `${i + 1}. (${m.knowledgeType}) ${m.title}${asOf}\n   ${m.abstract}`
              })
              .join("\n")
          )
        : ""

    const messageCount = formattedMessages.split("<message").length - 1

    const prompt = CLASSIFIER_CONVERSATION_PROMPT.replace("{{TOPIC}}", conversation.topicSummary ?? "No topic set")
      .replace("{{PARTICIPANTS}}", conversation.participantIds.map((id) => id.slice(-8)).join(", "))
      .replace("{{MESSAGE_COUNT}}", String(messageCount))
      .replace("{{MESSAGES}}", formattedMessages)
      .replace("{{EXISTING_MEMO_SECTION}}", existingMemoSection)

    const openItemsSection =
      openActionItems.length > 0
        ? CLASSIFIER_OPEN_ACTION_ITEMS_TEMPLATE.replace(
            "{{ITEMS}}",
            openActionItems.map((m, i) => `${i + 1}. ${m.title}\n   ${m.abstract}`).join("\n")
          )
        : null

    const { value } = await this.ai.generateObject({
      model: config.modelId,
      schema: openItemsSection ? conversationClassificationWithOpenItemsSchema : conversationClassificationSchema,
      messages: [
        { role: "system", content: CLASSIFIER_CONVERSATION_SYSTEM_PROMPT },
        { role: "user", content: openItemsSection ? `${prompt}\n\n${openItemsSection}` : prompt },
      ],
      temperature: config.temperature,
      repair: memoRepair,
      telemetry: {
        functionId: "memo-classify-conversation",
        metadata: {
          conversationId: conversation.id,
          messageCount,
          existingMemoCount: existingMemos.length,
          openActionItemCount: openActionItems.length,
        },
      },
      context: { workspaceId: context.workspaceId, origin: "system" },
    })

    return {
      isKnowledgeWorthy: value.isKnowledgeWorthy,
      shouldReviseExisting: existingMemos.length > 0 ? (value.shouldReviseExisting ?? false) : false,
      revisionReason: value.revisionReason ?? null,
      confidence: value.confidence ?? 0.5,
      settlesOpenActionItem: "settlesOpenActionItem" in value && value.settlesOpenActionItem === true,
    }
  }
}
