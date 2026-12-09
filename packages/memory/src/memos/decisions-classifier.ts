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

function worthinessConfidence(worth: ChoiceAnswer): number {
  if (Object.keys(worth.probabilities).length === 0) return worth.confidence
  return WORTHY_CHOICES.reduce((sum, choice) => sum + (worth.probabilities[choice] ?? 0), 0)
}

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

    if (existingMemos.length > 0) {
      questions[KEY.revise] = { type: "noul", instructions: REVISE_INSTRUCTIONS }
    }

    return questions
  }
}
