import { AISpendDeniedError, type DecisionsAvailability, type AIResidencyPolicy } from "@threahq/agent-runtime"
import { logger } from "@threahq/backend-common"
import type { BoundaryExtractor, ExtractionContext, ExtractionResult, SplitContext, SplitProposal } from "./types"

export class ResidencyRoutedBoundaryExtractor implements BoundaryExtractor {
  private readonly residency: AIResidencyPolicy
  private readonly decisions: Pick<BoundaryExtractor, "extract">
  private readonly inference: BoundaryExtractor
  private readonly availability: DecisionsAvailability

  constructor(deps: {
    residency: AIResidencyPolicy
    decisions: Pick<BoundaryExtractor, "extract">
    inference: BoundaryExtractor
    availability: DecisionsAvailability
  }) {
    this.residency = deps.residency
    this.decisions = deps.decisions
    this.inference = deps.inference
    this.availability = deps.availability
  }

  async extract(context: ExtractionContext): Promise<ExtractionResult> {
    if ((await this.residency.isPinned(context.workspaceId)) || !this.availability.isAvailable) {
      return this.inference.extract(context)
    }

    try {
      return await this.decisions.extract(context)
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      this.availability.recordFailure(error)
      logger.warn(
        { error, workspaceId: context.workspaceId, streamType: context.streamType },
        "Decision-model boundary extraction failed, falling back to the inference path"
      )
      return this.inference.extract(context)
    }
  }

  splitConversation(context: SplitContext): Promise<SplitProposal> {
    return this.inference.splitConversation(context)
  }
}
