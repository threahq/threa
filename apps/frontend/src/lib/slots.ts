import {
  sharedMessageSlotKey,
  type ContentRange,
  type SharedMessageRef,
  type SharedMessageSlot,
  type SlotMap,
} from "@threahq/types"

export interface SlotCarrier {
  slots?: SlotMap
  sharedMessages?: Record<string, SharedMessageSlot>
}

export function rekeyLegacySharedMessages(sharedMessages: Record<string, SharedMessageSlot>): SlotMap {
  const slots: SlotMap = {}
  for (const slot of Object.values(sharedMessages)) {
    slots[sharedMessageSlotKey(slot.messageId)] = slot
  }
  return slots
}

export function normalizeSlotCarrier(carrier: SlotCarrier): SlotMap | null {
  if (carrier.slots) return carrier.slots
  if (carrier.sharedMessages) return rekeyLegacySharedMessages(carrier.sharedMessages)
  return null
}

function readPin(attrs: { version?: unknown; range?: unknown } | undefined): {
  version: number | null
  range: ContentRange | null
} {
  const version = typeof attrs?.version === "number" ? attrs.version : null
  const range = attrs?.range as { from?: unknown; to?: unknown } | null | undefined
  const hasRange = typeof range?.from === "number" && typeof range?.to === "number"
  return { version, range: hasRange ? { from: range!.from as number, to: range!.to as number } : null }
}

function walkSharedMessageNodes(node: unknown, visit: (ref: SharedMessageRef) => void): void {
  if (!node || typeof node !== "object") return
  const doc = node as { type?: unknown; attrs?: unknown; content?: unknown }
  if (doc.type === "sharedMessage") {
    const attrs = doc.attrs as { messageId?: unknown; version?: unknown; range?: unknown } | undefined
    if (typeof attrs?.messageId === "string") visit({ messageId: attrs.messageId, ...readPin(attrs) })
  }
  if (Array.isArray(doc.content)) {
    for (const child of doc.content) walkSharedMessageNodes(child, visit)
  }
}

export function collectReferencedSlotKeys(events: Iterable<{ readonly payload?: unknown }>): Set<string> {
  const keys = new Set<string>()
  for (const event of events) {
    const contentJson = (event.payload as { contentJson?: unknown } | undefined)?.contentJson
    walkSharedMessageNodes(contentJson, (ref) => keys.add(sharedMessageSlotKey(ref.messageId, ref.version, ref.range)))
  }
  return keys
}
