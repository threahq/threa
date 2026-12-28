import { parseModelId, type ModelRegistry, type AIResidencyPolicy } from "@threahq/agent-runtime"
import type { FeatureFlagValue, ModelAccess, ModelTier, WorkspaceSettings } from "@threahq/types"
import type { TurnPurpose } from "./turn-purpose"

export type ResolvedTurnModel = { route: string } & ChosenTurnModel

type ChosenTurnModel =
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
  | ModelBlockCause
  | "provider_failed"

export type ModelBlockCause = "residency_pinned" | "model_unavailable" | Exclude<ModelAccess, "available">

const PRIMARY_FALLBACK_MODEL = "anthropic/claude-haiku-5.5"
const SECONDARY_FALLBACK_MODEL = "openai/gpt-6-luna"

export function fallbackModelFor(model: string): string {
  return model === PRIMARY_FALLBACK_MODEL ? SECONDARY_FALLBACK_MODEL : PRIMARY_FALLBACK_MODEL
}

export interface ModelEntitlements {
  premiumModels: boolean
  lockedModels: boolean
}

export interface ModelPlacement {
  residencyPinned: boolean
  isSingleRegion: (model: string) => boolean
  routesFor: (model: string) => string[]
  tierOf: (model: string) => ModelTier
  entitlements: ModelEntitlements
}

export interface ModelPlacementDeps {
  modelRegistry: Pick<ModelRegistry, "isChatModel" | "isSingleRegion" | "getTier">
  aiResidency: AIResidencyPolicy
  routesFor: (model: string) => string[]
  loadModelEntitlements: (workspaceId: string) => Promise<ModelEntitlements>
}

export interface TurnModelContext extends ModelPlacement {
  purpose: TurnPurpose
  supersededSession: { responseValidationFailed: boolean } | null
  activeSubagentModel?: string | null
  providerFailedRoute?: string | null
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
  const routes = routesOf(placed.model, turnContext)
  const failed = turnContext.providerFailedRoute
  if (!failed) return { ...placed, route: routes[0]! }
  const fallback = switchedFrom(placed.model, fallbackModelFor(placed.model), "provider_failed")
  const fallbackRoutes = routesOf(fallback.model, turnContext)
  if (routes.includes(failed)) {
    const nextRoute = routes[routes.indexOf(failed) + 1]
    if (nextRoute) return { ...placed, route: nextRoute }
    const failedProvider = parseModelId(failed).provider
    return {
      ...fallback,
      route: fallbackRoutes.find((route) => parseModelId(route).provider !== failedProvider) ?? fallbackRoutes[0]!,
    }
  }
  const nextFallbackRoute = fallbackRoutes.includes(failed)
    ? fallbackRoutes[fallbackRoutes.indexOf(failed) + 1]
    : undefined
  if (nextFallbackRoute) return { ...fallback, route: nextFallbackRoute }
  return { ...placed, route: routes[0]! }
}

export function resolveModelChain(
  persona: { model: string; escalationModel: string | null },
  turnContext: TurnModelContext
): string[] {
  const placed = resolveTurnModel(persona, turnContext)
  const next = fallbackModelFor(placed.model)
  return [...new Set([placed.model, next, fallbackModelFor(next)])]
    .filter((model) => modelBlockCause(model, turnContext) === null)
    .map((model) => routesOf(model, turnContext)[0]!)
}

function routesOf(model: string, placement: Pick<ModelPlacement, "routesFor">): string[] {
  const routes = placement.routesFor(model)
  if (routes.length === 0) throw new Error(`No provider is configured for any route of ${model}`)
  return routes
}

export function modelBlockCause(model: string, placement: ModelPlacement): ModelBlockCause | null {
  if (placement.residencyPinned && placement.isSingleRegion(model)) return "residency_pinned"
  if (placement.routesFor(model).length === 0) return "model_unavailable"
  const tier = placement.tierOf(model)
  if (tier === "locked" && !placement.entitlements.lockedModels) return "plan_locked"
  if (tier === "premium" && !placement.entitlements.premiumModels) return "premium_disabled"
  return null
}

export function modelEntitlementsLoader(deps: {
  workspaceSettingsService: { getSettings(workspaceId: string): Promise<Pick<WorkspaceSettings, "premiumModels">> }
  featureFlagService: {
    getWorkspaceFlag(workspaceId: string, key: "lockedModels"): Promise<FeatureFlagValue<"lockedModels">>
  }
}): (workspaceId: string) => Promise<ModelEntitlements> {
  return async (workspaceId) => {
    const [settings, lockedModels] = await Promise.all([
      deps.workspaceSettingsService.getSettings(workspaceId),
      deps.featureFlagService.getWorkspaceFlag(workspaceId, "lockedModels"),
    ])
    return { premiumModels: settings.premiumModels, lockedModels: lockedModels === "on" }
  }
}

export async function loadModelPlacement(deps: ModelPlacementDeps, workspaceId: string): Promise<ModelPlacement> {
  const [residencyPinned, entitlements] = await Promise.all([
    deps.aiResidency.isPinned(workspaceId),
    deps.loadModelEntitlements(workspaceId),
  ])
  return {
    residencyPinned,
    isSingleRegion: (model) => deps.modelRegistry.isSingleRegion(model),
    routesFor: deps.routesFor,
    tierOf: (model) => deps.modelRegistry.getTier(model),
    entitlements,
  }
}

export async function loadModelOffer(
  deps: ModelPlacementDeps,
  workspaceId: string
): Promise<(model: string) => boolean> {
  const placement = await loadModelPlacement(deps, workspaceId)
  return (model) => deps.modelRegistry.isChatModel(model) && modelBlockCause(model, placement) === null
}

function unblockedModelFor(model: string, persona: { model: string }, turnContext: TurnModelContext): string {
  return model !== persona.model && !modelBlockCause(persona.model, turnContext)
    ? persona.model
    : fallbackModelFor(model)
}

function switchedFrom(fromModel: string, model: string, cause: TurnModelEscalationCause): ChosenTurnModel {
  return { model, escalated: true, fromModel, cause }
}

function resolveRuleModel(
  persona: { model: string; escalationModel: string | null },
  turnContext: TurnModelContext
): ChosenTurnModel {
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
