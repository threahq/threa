import type { ModelRegistry, AIResidencyPolicy } from "@threahq/agent-runtime"
import type { TurnPurpose } from "./turn-purpose"

export type ResolvedTurnModel =
  | { model: string; escalated: false }
  | {
      model: string
      escalated: true
      fromModel: string
      cause: TurnModelEscalationCause
    }

export type TurnModelEscalationCause =
  | "previous_attempt_failed_validation"
  | "subagent"
  | "residency_pinned"
  | "model_unavailable"
  | "provider_failed"

const PRIMARY_FALLBACK_MODEL = "openrouter:anthropic/claude-haiku-5.5"
const SECONDARY_FALLBACK_MODEL = "openrouter:openai/gpt-6-luna"

export function fallbackModelFor(model: string): string {
  return model === PRIMARY_FALLBACK_MODEL ? SECONDARY_FALLBACK_MODEL : PRIMARY_FALLBACK_MODEL
}

export interface TurnModelContext {
  purpose: TurnPurpose
  supersededSession: { responseValidationFailed: boolean } | null
  activeSubagentModel?: string | null
  residencyPinned: boolean
  isSingleRegion: (model: string) => boolean
  canRunModel: (model: string) => boolean
  providerFailedModel?: string | null
}

export function resolveTurnModel(
  persona: { model: string; escalationModel: string | null },
  turnContext: TurnModelContext
): ResolvedTurnModel {
  const chosen = resolveRuleModel(persona, turnContext)
  const blocked = modelBlockCause(chosen.model, turnContext)
  const placed = blocked
    ? switchedFrom(chosen.model, unblockedModelFor(chosen.model, persona, turnContext), blocked)
    : chosen
  return turnContext.providerFailedModel === placed.model
    ? switchedFrom(placed.model, fallbackModelFor(placed.model), "provider_failed")
    : placed
}

export function modelBlockCause(
  model: string,
  placement: Pick<TurnModelContext, "residencyPinned" | "isSingleRegion" | "canRunModel">
): "residency_pinned" | "model_unavailable" | null {
  if (placement.residencyPinned && placement.isSingleRegion(model)) return "residency_pinned"
  if (!placement.canRunModel(model)) return "model_unavailable"
  return null
}

export async function loadModelOffer(
  deps: {
    modelRegistry: Pick<ModelRegistry, "isChatModel" | "isSingleRegion">
    aiResidency: AIResidencyPolicy
    canRunModel: (model: string) => boolean
  },
  workspaceId: string
): Promise<(model: string) => boolean> {
  const placement = {
    residencyPinned: await deps.aiResidency.isPinned(workspaceId),
    isSingleRegion: (model: string) => deps.modelRegistry.isSingleRegion(model),
    canRunModel: deps.canRunModel,
  }
  return (model) => deps.modelRegistry.isChatModel(model) && modelBlockCause(model, placement) === null
}

function unblockedModelFor(model: string, persona: { model: string }, turnContext: TurnModelContext): string {
  return model !== persona.model && !modelBlockCause(persona.model, turnContext)
    ? persona.model
    : fallbackModelFor(model)
}

function switchedFrom(fromModel: string, model: string, cause: TurnModelEscalationCause): ResolvedTurnModel {
  return { model, escalated: true, fromModel, cause }
}

function resolveRuleModel(
  persona: { model: string; escalationModel: string | null },
  turnContext: TurnModelContext
): ResolvedTurnModel {
  const { purpose, supersededSession, activeSubagentModel } = turnContext
  if (activeSubagentModel) {
    return activeSubagentModel === persona.model
      ? { model: persona.model, escalated: false }
      : { model: activeSubagentModel, escalated: true, fromModel: persona.model, cause: "subagent" }
  }
  if (
    purpose.kind === "supersede_rerun" &&
    supersededSession?.responseValidationFailed &&
    persona.escalationModel !== null &&
    persona.escalationModel !== persona.model
  ) {
    return {
      model: persona.escalationModel,
      escalated: true,
      fromModel: persona.model,
      cause: "previous_attempt_failed_validation",
    }
  }
  return { model: persona.model, escalated: false }
}
