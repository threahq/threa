import { botInvocationReactionMetadataSchema, type BotInvocationReactionEvent } from "@threahq/types"

export function parseReactionEvents(metadata: Record<string, unknown>): BotInvocationReactionEvent[] {
  return botInvocationReactionMetadataSchema.parse(metadata).reaction.events
}

export function reactionMetadata(events: BotInvocationReactionEvent[]): Record<string, unknown> {
  return { reaction: { events } }
}

export interface ReactionChange {
  action: BotInvocationReactionEvent["action"]
  emoji: string
  reactorId: string
}

export type ReactionPlan =
  | { kind: "unchanged" }
  | { kind: "insert" }
  | { kind: "replace"; invocationId: string; retained: BotInvocationReactionEvent[]; append: boolean }
  | { kind: "cancel"; invocationId: string }

function sameReaction(event: BotInvocationReactionEvent, reactorId: string, emoji: string): boolean {
  return event.reactorId === reactorId && event.emoji === emoji
}

function latestAction(
  events: BotInvocationReactionEvent[],
  change: ReactionChange
): BotInvocationReactionEvent["action"] | null {
  return events.findLast((event) => sameReaction(event, change.reactorId, change.emoji))?.action ?? null
}

export function planReactionChange(
  delivered: BotInvocationReactionEvent[],
  pending: { id: string; events: BotInvocationReactionEvent[] } | null,
  change: ReactionChange
): ReactionPlan {
  const pendingEvents = pending?.events ?? []
  const latest = latestAction([...delivered, ...pendingEvents], change)
  const alreadyReflected = change.action === "added" ? latest === "added" : latest !== "added"
  if (alreadyReflected) return { kind: "unchanged" }
  if (!pending) return { kind: "insert" }

  if (latestAction(pendingEvents, change) !== null) {
    const index = pendingEvents.findLastIndex((event) => sameReaction(event, change.reactorId, change.emoji))
    const retained = pendingEvents.filter((_, position) => position !== index)
    return retained.length === 0
      ? { kind: "cancel", invocationId: pending.id }
      : { kind: "replace", invocationId: pending.id, retained, append: false }
  }
  return { kind: "replace", invocationId: pending.id, retained: pendingEvents, append: true }
}
