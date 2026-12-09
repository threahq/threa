import { AISpendDeniedError, type DecisionsAvailability, type AIResidencyPolicy } from "@threahq/agent-runtime"
import { logger } from "@threahq/backend-common"
import type {
  ClassifiableConversation,
  ClassifierContext,
  ConversationClassification,
  ConversationClassifier,
} from "./classifier"
import type { Memo } from "./repository"

export class ResidencyRoutedMemoClassifier implements ConversationClassifier {
  private readonly residency: AIResidencyPolicy
  private readonly decisions: ConversationClassifier
  private readonly inference: ConversationClassifier
  private readonly availability: DecisionsAvailability

  constructor(deps: {
    residency: AIResidencyPolicy
    decisions: ConversationClassifier
    inference: ConversationClassifier
    availability: DecisionsAvailability
  }) {
    this.residency = deps.residency
    this.decisions = deps.decisions
    this.inference = deps.inference
    this.availability = deps.availability
  }

  async classifyConversation(
    conversation: ClassifiableConversation,
    formattedMessages: string,
    existingMemos: Memo[],
    openActionItems: Memo[],
    context: ClassifierContext
  ): Promise<ConversationClassification> {
    if ((await this.residency.isPinned(context.workspaceId)) || !this.availability.isAvailable) {
      return this.inference.classifyConversation(
        conversation,
        formattedMessages,
        existingMemos,
        openActionItems,
        context
      )
    }

    try {
      return await this.decisions.classifyConversation(
        conversation,
        formattedMessages,
        existingMemos,
        openActionItems,
        context
      )
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      this.availability.recordFailure(error)
      logger.warn(
        { error, workspaceId: context.workspaceId, conversationId: conversation.id },
        "Decision-model memo classification failed, falling back to the inference path"
      )
      return this.inference.classifyConversation(
        conversation,
        formattedMessages,
        existingMemos,
        openActionItems,
        context
      )
    }
  }
}
