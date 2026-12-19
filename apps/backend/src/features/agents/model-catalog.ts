import { modelPrice, type ModelRegistry, type OpenRouterPriceCatalog } from "@threahq/agent-runtime"
import type { ModelCatalogEntry } from "@threahq/types"
import { loadModelPlacement, modelBlockCause, type ModelPlacementDeps } from "./turn-model"

export interface ModelCatalogDeps extends ModelPlacementDeps {
  modelRegistry: ModelRegistry
  priceCatalog: OpenRouterPriceCatalog
}

export async function loadModelCatalog(deps: ModelCatalogDeps, workspaceId: string): Promise<ModelCatalogEntry[]> {
  const placement = await loadModelPlacement(deps, workspaceId)
  const registry = deps.modelRegistry
  return registry.getModelIds().flatMap((id) => {
    if (!registry.isChatModel(id)) return []
    const cause = modelBlockCause(id, placement)
    if (cause === "residency_pinned" || cause === "model_unavailable") return []
    return [
      {
        id,
        label: registry.getCapabilities(id)!.name,
        lab: registry.getLab(id),
        tier: registry.getTier(id),
        recommendedRank: registry.getRecommendedRank(id),
        supersededBy: registry.getSuccessor(id),
        singleRegion: registry.isSingleRegion(id),
        price: modelPrice(placement.routesFor(id)[0]!, deps.priceCatalog),
        access: cause ?? "available",
      },
    ]
  })
}
