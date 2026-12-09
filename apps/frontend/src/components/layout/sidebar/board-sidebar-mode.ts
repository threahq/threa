import { StreamTypes, type BoardLens, type BoardScopeStreamType, type StreamType } from "@threahq/types"
import type { BoardStreamStats } from "@/hooks/use-board-sidebar-stats"

export function boardScopeStreamId(stream: { type: StreamType; id: string; rootStreamId?: string | null }): string {
  return stream.type === StreamTypes.THREAD ? (stream.rootStreamId ?? stream.id) : stream.id
}

export function isBoardPath(pathname: string): boolean {
  return /^\/w\/[^/]+\/board$/.test(pathname)
}

export interface SidebarBoardMode {
  workspaceId: string
  includedStreamIds: ReadonlySet<string>
  excludedStreamIds: ReadonlySet<string>
  mutedStreamIds: ReadonlySet<string>
  focusHref: (streamId: string) => string
  applyInclude: (streamId: string) => void
  applyExclude: (streamId: string) => void
  scopeAllHref: (streamIds: string[]) => string
  labelFocusHref: (labelId: string) => string
  typeFocusHref: (type: BoardScopeStreamType) => string
  unreadFocusHref: () => string
  clearAxisHref: (param: string) => string
  setMuted: (streamId: string, mute: boolean) => void
  statsForStream: (streamId: string) => BoardStreamStats | null
  lensTotals: Record<BoardLens, number> | null
}
