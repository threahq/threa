import type { AI, ChoiceAnswer, DecisionQuestion } from "@threahq/agent-runtime"
import { choiceAnswer, noulAnswer } from "@threahq/agent-runtime"
import { logger } from "@threahq/backend-common"
import type { Memo } from "./repository"
import type { ClassifiableConversation, ClassifierContext, ConversationClassification } from "./classifier"
import { formatDate } from "@threahq/backend-common"
import { DECISIONS_MODEL_ID } from "../decisions-model"
import {
  MEMO_DECISION_REVISE_FLOOR,
  MEMO_DECISION_SETTLES_FLOOR,
  REVISE_INSTRUCTIONS,
  SETTLES_INSTRUCTIONS,
  WORTHINESS_CRITERIA,
  WORTHINESS_INSTRUCTIONS,
  WORTHY_CHOICES,
} from "./config"

const KEY = { worth: "worth", revise: "revise", settles: "settles" }

const WORTHY = new Set<string>(WORTHY_CHOICES)

/**
 * Belief that the conversation is worth capturing at all, which is what
 * `MEMO_GEM_CONFIDENCE_FLOOR` was authored to gate on.
 *
 * The answer's own `confidence` is confidence in ONE option out of ten, so a
 * belief split evenly between `decision` and `learning` reports ~0.45 while
 * being near-certain the conversation is worthy — and the caller's fingerprint
 * means a conversation dropped there is never re-asked. Summing the worthy
 * options recovers the binary question the floor is about. An answer that
 * carries no distribution at all falls back to the pick's own confidence.
 */
function worthinessConfidence(worth: ChoiceAnswer): number {
  if (Object.keys(worth.probabilities).length === 0) return worth.confidence
  return WORTHY_CHOICES.reduce((sum, choice) => sum + (worth.probabilities[choice] ?? 0), 0)
}

/**
 * The knowledge-worthiness gate as typed decisions instead of a prompt.
 *
 * Worthiness is a pick-one over what the conversation produced, so the answer
 * names the reason rather than asserting a boolean. The revision question
 * rides the same state for almost nothing, since a decisions call answers
 * every question in parallel against one shared input.
 *
 * Whether the conversation settles an open action item of its stream is asked
 * in a call of its own. Listing those items in the shared state made the
 * worthiness answer read a progress report on one of them as owed work.
 *
 * `revisionReason` is always null here: the decision model cannot write prose,
 * and nothing downstream reads it. The inference path still fills it.
 *
 * Reached only by workspaces that have not pinned their AI residency;
 * `ResidencyRoutedMemoClassifier` owns that choice.
 */
export class DecisionsMemoClassifier {
  constructor(
    private ai: AI,
    private modelId: string = DECISIONS_MODEL_ID
  ) {}

  async classifyConversation(
    conversation: ClassifiableConversation,
    formattedMessages: string,
    existingMemos: Memo[],
    openActionItems: Memo[],
    context: ClassifierContext
  ): Promise<ConversationClassification> {
    const messageCount = formattedMessages.split("<message").length - 1
    const state = this.buildState(conversation, formattedMessages, existingMemos, context, messageCount)
    const telemetry = {
      functionId: "memo-classify-conversation",
      metadata: {
        conversationId: conversation.id,
        messageCount,
        existingMemoCount: existingMemos.length,
        openActionItemCount: openActionItems.length,
      },
    }
    const callContext = { workspaceId: context.workspaceId, origin: "system" } as const

    const [result, settles] = await Promise.all([
      this.ai.generateDecisions({
        model: this.modelId,
        state,
        questions: this.buildQuestions(existingMemos),
        telemetry,
        context: callContext,
      }),
      openActionItems.length > 0
        ? this.ai.generateDecisions({
            model: this.modelId,
            state: {
              topic: state.topic,
              participants: state.participants,
              messageCount,
              messages: formattedMessages,
              openActionItems: openActionItems.map((memo) => ({ title: memo.title, abstract: memo.abstract })),
            },
            questions: { [KEY.settles]: { type: "noul", instructions: SETTLES_INSTRUCTIONS } },
            telemetry,
            context: callContext,
          })
        : null,
    ])

    const worth = choiceAnswer(result, KEY.worth)
    if (!(worth.choice in WORTHINESS_CRITERIA)) {
      logger.warn(
        { choice: worth.choice, conversationId: conversation.id, workspaceId: context.workspaceId },
        "Decision model returned an unoffered worthiness choice; treating the conversation as not worth capturing"
      )
    }

    return {
      isKnowledgeWorthy: WORTHY.has(worth.choice),
      shouldReviseExisting: existingMemos.length > 0 && noulAnswer(result, KEY.revise) >= MEMO_DECISION_REVISE_FLOOR,
      revisionReason: null,
      confidence: worthinessConfidence(worth),
      settlesOpenActionItem: settles !== null && noulAnswer(settles, KEY.settles) >= MEMO_DECISION_SETTLES_FLOOR,
    }
  }

  private buildState(
    conversation: ClassifiableConversation,
    formattedMessages: string,
    existingMemos: Memo[],
    context: ClassifierContext,
    messageCount: number
  ) {
    const tz = context.authorTimezone ?? "UTC"
    return {
      topic: conversation.topicSummary,
      // Last 8 characters, matching the inference prompt: enough to tell two
      // participants apart in a short list.
      participants: conversation.participantIds.map((id) => id.slice(-8)),
      messageCount,
      messages: formattedMessages,
      existingMemos: existingMemos.map((memo) => ({
        knowledgeType: memo.knowledgeType,
        title: memo.title,
        abstract: memo.abstract,
        asOf: memo.latestSourceAt ? formatDate(memo.latestSourceAt, tz, "YYYY-MM-DD") : null,
      })),
    }
  }

  private buildQuestions(existingMemos: Memo[]): Record<string, DecisionQuestion> {
    const questions: Record<string, DecisionQuestion> = {
      [KEY.worth]: { type: "choice", instructions: WORTHINESS_INSTRUCTIONS, criteria: WORTHINESS_CRITERIA },
    }

    // With no memos there is nothing to revise, and the question would have no
    // state to read — the inference path forces the same false.
    if (existingMemos.length > 0) {
      questions[KEY.revise] = { type: "noul", instructions: REVISE_INSTRUCTIONS }
    }

    return questions
  }
}
