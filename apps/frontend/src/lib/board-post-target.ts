import { CompanionModes, StreamTypes, type CompanionMode } from "@threahq/types"
import type { CachedStream } from "@/stores/workspace-store"

export const NEW_SCRATCHPAD = "new:scratchpad"
export const NEW_QUICK_NOTE = "new:quick-note"

export function newScratchpadModeOf(value: string): CompanionMode | null {
  if (value === NEW_SCRATCHPAD) return CompanionModes.ON
  if (value === NEW_QUICK_NOTE) return CompanionModes.OFF
  return null
}

const POSTABLE_TYPES = new Set<string>([StreamTypes.CHANNEL, StreamTypes.DM, StreamTypes.SCRATCHPAD])

export function isPostableStream(stream: Pick<CachedStream, "type" | "archivedAt" | "e2eEnabled">): boolean {
  return POSTABLE_TYPES.has(stream.type) && !stream.archivedAt && stream.e2eEnabled !== true
}
