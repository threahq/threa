import { StreamTypes } from "@threahq/types"
import type { CachedStream } from "@/stores/workspace-store"
import type { BoardPostTarget } from "@/hooks/use-conversations"

export const NEW_SCRATCHPAD = "new:scratchpad"
export const NEW_QUICK_NOTE = "new:quick-note"

export function isNewStreamTarget(value: string): boolean {
  return value === NEW_SCRATCHPAD || value === NEW_QUICK_NOTE
}

const POSTABLE_TYPES = new Set<string>([StreamTypes.CHANNEL, StreamTypes.DM])

export function isPostableStream(stream: Pick<CachedStream, "type" | "archivedAt" | "e2eEnabled">): boolean {
  return POSTABLE_TYPES.has(stream.type) && !stream.archivedAt && stream.e2eEnabled !== true
}

export function targetForValue(value: string): BoardPostTarget | null {
  if (!value) return null
  if (value === NEW_SCRATCHPAD) return { type: "newScratchpad", companionMode: "on" }
  if (value === NEW_QUICK_NOTE) return { type: "newScratchpad", companionMode: "off" }
  return { type: "stream", streamId: value }
}
