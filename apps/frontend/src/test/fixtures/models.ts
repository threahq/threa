import type { ModelCatalogEntry } from "@threahq/types"

export function createMockModel(
  id: string,
  label: string,
  overrides: Partial<ModelCatalogEntry> = {}
): ModelCatalogEntry {
  return {
    id,
    label,
    lab: "anthropic",
    tier: "standard",
    recommendedRank: null,
    supersededBy: null,
    singleRegion: false,
    price: null,
    access: "available",
    ...overrides,
  }
}
