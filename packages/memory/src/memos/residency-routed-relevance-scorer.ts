import { AISpendDeniedError, type DecisionsAvailability, type AIResidencyPolicy } from "@threahq/agent-runtime"
import { logger } from "@threahq/backend-common"
import type { RelevanceScorerLike } from "./relevance-scorer"
import type { RerankCandidate, RerankContext } from "./reranker"

export class ResidencyRoutedRelevanceScorer implements RelevanceScorerLike {
  private readonly residency: AIResidencyPolicy
  private readonly decisions: RelevanceScorerLike
  private readonly availability: DecisionsAvailability

  constructor(deps: {
    residency: AIResidencyPolicy
    decisions: RelevanceScorerLike
    availability: DecisionsAvailability
  }) {
    this.residency = deps.residency
    this.decisions = deps.decisions
    this.availability = deps.availability
  }

  async score(query: string, candidates: RerankCandidate[], context: RerankContext): Promise<number[] | null> {
    if ((await this.residency.isPinned(context.workspaceId)) || !this.availability.isAvailable) return null

    try {
      return await this.decisions.score(query, candidates, context)
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      this.availability.recordFailure(error)
      logger.warn({ error, workspaceId: context.workspaceId }, "Decision-model relevance scoring failed")
      return null
    }
  }
}
