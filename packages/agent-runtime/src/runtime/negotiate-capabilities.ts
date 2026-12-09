import { areToolCategoriesAllowed, type ToolPrivacyCategory } from "@threahq/types"
import type { AgentTool } from "./agent-tool"

export const TrustTiers = {
  FIRST_PARTY_INPROC: "first-party-inproc",
  FIRST_PARTY_ATTESTED: "first-party-attested",
  THIRD_PARTY: "third-party",
} as const

export type TrustTier = (typeof TrustTiers)[keyof typeof TrustTiers]

export const EXTERNAL_SEALED_DELIVERY = true

export interface SealingContext {
  streamIsE2e: boolean
  actorHasGrant: boolean
  externalSealedDelivery: boolean
}

export type DeliveryVerdict =
  | { delivery: "plaintext" }
  | { delivery: "sealed" }
  | { delivery: "denied"; reason: "no-key-grant" | "sealed-policy-disabled" }

export function resolveDeliveryVerdict(params: { trust: TrustTier; sealing: SealingContext }): DeliveryVerdict {
  const { trust, sealing } = params
  if (!sealing.streamIsE2e) return { delivery: "plaintext" }
  if (!sealing.actorHasGrant) return { delivery: "denied", reason: "no-key-grant" }
  if (trust === TrustTiers.THIRD_PARTY && !sealing.externalSealedDelivery) {
    return { delivery: "denied", reason: "sealed-policy-disabled" }
  }
  return { delivery: "sealed" }
}

export interface NegotiateCapabilitiesParams {
  streamPolicy: ToolPrivacyCategory[] | null | undefined
  tools: AgentTool[]
}

export interface NegotiatedCapabilities {
  tools: AgentTool[]
}

export function negotiateCapabilities({ streamPolicy, tools }: NegotiateCapabilitiesParams): NegotiatedCapabilities {
  return {
    tools: tools.filter((tool) => areToolCategoriesAllowed(streamPolicy, tool.config.categories)),
  }
}
