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
}): BoundaryExtractor {
  return new ResidencyRoutedBoundaryExtractor({
    residency: deps.aiResidency,
    decisions: new DecisionsBoundaryExtractor(deps.ai, deps.configResolver),
    inference: new LLMBoundaryExtractor(deps.ai, deps.configResolver),
    availability: deps.decisionsAvailability,
  })
}
