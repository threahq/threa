import type { AI, DecisionsAvailability, AIResidencyPolicy, ConfigResolver } from "@threahq/agent-runtime"
import { DecisionsBoundaryExtractor } from "./decisions-extractor"
import { LLMBoundaryExtractor } from "./llm-extractor"
import { ResidencyRoutedBoundaryExtractor } from "./residency-routed-extractor"
import type { BoundaryExtractor } from "./types"

export function createBoundaryExtractor(deps: {
  ai: AI
  configResolver: ConfigResolver
  aiResidency: AIResidencyPolicy
  decisionsAvailability: DecisionsAvailability
  /** The decision model unpinned workspaces extract with; null when the deployment runs none, so all take inference. */
  decisionsModel?: string | null
}): BoundaryExtractor {
  const inference = new LLMBoundaryExtractor(deps.ai, deps.configResolver)
  if (deps.decisionsModel === null) return inference
  return new ResidencyRoutedBoundaryExtractor({
    residency: deps.aiResidency,
    decisions: new DecisionsBoundaryExtractor(deps.ai, deps.configResolver, deps.decisionsModel),
    inference,
    availability: deps.decisionsAvailability,
  })
}
