import type { BoardScopeStreamType } from "@threahq/types"

export const BOARD_STREAM_TYPE_LABELS: Record<BoardScopeStreamType, string> = {
  channel: "Channels",
  dm: "DMs",
  scratchpad: "Scratchpads",
  system: "System",
}
