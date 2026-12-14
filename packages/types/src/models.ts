export const MODEL_TIERS = ["standard", "premium", "locked"] as const
export type ModelTier = (typeof MODEL_TIERS)[number]

export const MODEL_ACCESS = ["available", "premium_disabled", "plan_locked"] as const
export type ModelAccess = (typeof MODEL_ACCESS)[number]

export interface ModelCatalogEntry {
  id: string
  label: string
  lab: string
  tier: ModelTier
  recommendedRank: number | null
  supersededBy: string | null
  singleRegion: boolean
  price: { inputPerMTok: number; outputPerMTok: number } | null
  access: ModelAccess
}
