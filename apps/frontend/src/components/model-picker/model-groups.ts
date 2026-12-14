import type { ModelCatalogEntry } from "@threahq/types"
import { modelDisplayName } from "@/lib/model-display"

export type ModelGroupId = "recommended" | "more" | "premium" | "locked" | "older"

const MODEL_GROUP_ORDER: readonly ModelGroupId[] = ["recommended", "more", "premium", "locked", "older"]

const MODEL_GROUP_LABELS: Record<ModelGroupId, string> = {
  recommended: "Recommended",
  more: "More models",
  premium: "Premium",
  locked: "Needs a higher plan",
  older: "Older models",
}

const PRICE_LEGEND = "per 1M tokens, in · out"
const PREMIUM_DISABLED_NOTE = "An admin can allow these"

export interface ModelGroup {
  id: ModelGroupId
  label: string
  note: string | null
  entries: ModelCatalogEntry[]
}

function groupOf(entry: ModelCatalogEntry): ModelGroupId {
  if (entry.supersededBy !== null) return "older"
  if (entry.access === "plan_locked") return "locked"
  if (entry.tier === "premium") return "premium"
  if (entry.recommendedRank !== null) return "recommended"
  return "more"
}

export function groupModels(entries: readonly ModelCatalogEntry[]): ModelGroup[] {
  const buckets = new Map<ModelGroupId, ModelCatalogEntry[]>()
  for (const entry of entries) {
    const id = groupOf(entry)
    buckets.set(id, [...(buckets.get(id) ?? []), entry])
  }
  buckets.get("recommended")?.sort((a, b) => a.recommendedRank! - b.recommendedRank!)
  return MODEL_GROUP_ORDER.flatMap((id) => {
    const grouped = buckets.get(id)
    if (!grouped) return []
    const premiumDisabled = grouped.some((entry) => entry.access === "premium_disabled")
    return [
      { id, label: MODEL_GROUP_LABELS[id], note: premiumDisabled ? PREMIUM_DISABLED_NOTE : null, entries: grouped },
    ]
  })
}

export function modelGroupCaption(group: ModelGroup, isFirst: boolean, hasPrices: boolean): string | null {
  return group.note ?? (isFirst && hasPrices ? PRICE_LEGEND : null)
}

export function isModelSelectable(entry: ModelCatalogEntry): boolean {
  return entry.access === "available"
}

export function availableSuccessor(
  entry: ModelCatalogEntry | undefined,
  catalog: readonly ModelCatalogEntry[]
): ModelCatalogEntry | null {
  if (!entry?.supersededBy) return null
  return catalog.find((candidate) => candidate.id === entry.supersededBy && isModelSelectable(candidate)) ?? null
}

export function modelSubline(entry: ModelCatalogEntry, catalog: readonly ModelCatalogEntry[]): string | null {
  if (entry.supersededBy !== null) {
    const successor = catalog.find((candidate) => candidate.id === entry.supersededBy)
    return `Older → use ${successor?.label ?? modelDisplayName(entry.supersededBy)}`
  }
  return entry.singleRegion ? "Can only run in one region" : null
}

function formatRate(perMTok: number): string {
  if (Number.isInteger(perMTok)) return `$${perMTok}`
  return `$${perMTok.toFixed(3).replace(/0$/, "")}`
}

export function formatModelPrice(price: ModelCatalogEntry["price"]): string | null {
  if (price === null) return null
  return `${formatRate(price.inputPerMTok)} · ${formatRate(price.outputPerMTok)}`
}

export function unlistedModelEntry(id: string): ModelCatalogEntry {
  return {
    id,
    label: modelDisplayName(id),
    lab: "",
    tier: "standard",
    recommendedRank: null,
    supersededBy: null,
    singleRegion: false,
    price: null,
    access: "available",
  }
}
