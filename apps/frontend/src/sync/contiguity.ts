import type { MessagesMovedEventPayload } from "@threahq/types"

export interface ContiguityCheckEvent {
  id: string
  sequence: string
  broadcastSequence?: string | null
  eventType: string
  payload: unknown
  _status?: string | null
}

export interface PersistedTail {
  latestSequence: string | null
  latestBroadcastSequence: string | null
}

export interface TimelineHole {
  afterEventId: string
  afterSequence: string
  missingCount: number
}

function collectVacatedBroadcastSlots(events: ContiguityCheckEvent[]): Set<number> {
  const vacated = new Set<number>()
  for (const event of events) {
    if (event.eventType !== "messages:moved") continue
    const declared = (event.payload as Partial<MessagesMovedEventPayload> | undefined)?.vacatedBroadcastSequences
    if (!Array.isArray(declared)) continue
    for (const slot of declared) {
      const num = Number(slot)
      if (Number.isFinite(num)) vacated.add(num)
    }
  }
  return vacated
}

export function computeTimelineHoles(events: ContiguityCheckEvent[]): TimelineHole[] {
  const chain: ContiguityCheckEvent[] = []
  for (const event of events) {
    if (event._status === "pending" || event._status === "failed") continue
    if (event.broadcastSequence == null) continue
    chain.push(event)
  }
  if (chain.length < 2) return []

  const vacated = collectVacatedBroadcastSlots(events)
  const holes: TimelineHole[] = []

  for (let i = 1; i < chain.length; i++) {
    const previous = chain[i - 1]
    const current = chain[i]
    const previousSlot = Number(previous.broadcastSequence)
    const currentSlot = Number(current.broadcastSequence)
    let missingCount = 0
    for (let slot = previousSlot + 1; slot < currentSlot; slot++) {
      if (!vacated.has(slot)) missingCount++
    }
    if (missingCount > 0) {
      holes.push({
        afterEventId: previous.id,
        afterSequence: previous.sequence,
        missingCount,
      })
    }
  }

  return holes
}

export function holesSignature(holes: TimelineHole[]): string {
  return holes.map((hole) => `${hole.afterEventId}:${hole.missingCount}`).join("|")
}

export function detectSequenceGap(
  tail: PersistedTail,
  incoming: Pick<ContiguityCheckEvent, "sequence" | "broadcastSequence">
): string | null {
  if (tail.latestSequence === null) return null
  if (incoming.broadcastSequence != null && tail.latestBroadcastSequence != null) {
    return Number(incoming.broadcastSequence) > Number(tail.latestBroadcastSequence) + 1 ? tail.latestSequence : null
  }
  return Number(incoming.sequence) > Number(tail.latestSequence) + 1 ? tail.latestSequence : null
}
