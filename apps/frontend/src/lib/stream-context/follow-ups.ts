import type { AgentOutcomeSummary, FollowUpOutcomeSummary } from "@threahq/types"
import type { DerivedStreamContext, FollowUpContextItem } from "./types"

export function followUpContextItems(outcomes: readonly AgentOutcomeSummary[]): FollowUpContextItem[] {
  return outcomes
    .filter((outcome): outcome is FollowUpOutcomeSummary => outcome.kind === "follow_up")
    .map((outcome) => ({
      key: `follow_up:${outcome.id}`,
      category: "follow_up" as const,
      createdAt: outcome.createdAt,
      sourceMessageId: outcome.anchorEventId,
      snippet: "",
      followUpId: outcome.id,
      note: outcome.title,
      status: outcome.status,
      scheduledFor: outcome.scheduledFor,
    }))
}

export function withFollowUps(
  derived: DerivedStreamContext,
  followUpItems: FollowUpContextItem[]
): DerivedStreamContext {
  if (followUpItems.length === 0) return derived
  const items = [...derived.items, ...followUpItems].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return {
    items,
    counts: { ...derived.counts, follow_up: followUpItems.length },
    total: derived.total + followUpItems.length,
  }
}
