import type { StreamWithPreview, SidebarSectionKey } from "@threahq/types"
import type { UnreadReactionSignal } from "@/sync/unread-counters"

export type UrgencyLevel = "mentions" | "ai" | "bot" | "activity" | "quiet"

export type SortType = "activity" | "importance"

export type SectionKey = SidebarSectionKey

export interface StreamItemData extends StreamWithPreview {
  urgency: UrgencyLevel
  section: SectionKey
  dmPeerUserId?: string
  nameDecrypting?: boolean
  hasLoadedDraft?: boolean
  treeRootId: string | null
  treeParentId?: string
  held?: boolean
  unreadReaction?: UnreadReactionSignal
}
