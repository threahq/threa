import type { DelegationSummary } from "@threahq/types"
import type { DelegationContextItem, DerivedStreamContext } from "./types"

export function delegationContextItems(delegations: readonly DelegationSummary[]): DelegationContextItem[] {
  return delegations.map((delegation) => ({
    key: `delegation:${delegation.id}`,
    category: "delegation" as const,
    createdAt: delegation.createdAt,
    sourceMessageId: delegation.createdEventId,
    snippet: "",
    delegationId: delegation.id,
    title: delegation.title,
    status: delegation.status,
    claimedByLabel: delegation.claimedByLabel,
    statusNote: delegation.statusNote,
    resultMessageId: delegation.resultMessageId,
  }))
}

export function withDelegations(
  derived: DerivedStreamContext,
  delegationItems: DelegationContextItem[]
): DerivedStreamContext {
  if (delegationItems.length === 0) return derived
  const items = [...derived.items, ...delegationItems].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return {
    items,
    counts: { ...derived.counts, delegation: delegationItems.length },
    total: derived.total + delegationItems.length,
  }
}
