import type { NavigateFunction } from "react-router-dom"
import type { StreamMember, User } from "@threahq/types"
import type { UrgencyLevel } from "@/components/layout/sidebar/types"
import type { useWorkspaceStreams } from "@/stores/workspace-store"

export type WorkspaceStream = ReturnType<typeof useWorkspaceStreams>[number]

export interface QuickSwitcherItem {
  id: string
  label: string
  icon?: React.ComponentType<{ className?: string }>
  avatarUrl?: string
  description?: string
  archived?: boolean
  group?: string
  href?: string
  onSelect: () => void
  contextMenu?: React.ReactNode
  onLongPress?: () => void
  urgency?: UrgencyLevel
  unreadCount?: number
  mentionCount?: number
}

export interface ModeContext {
  workspaceId: string
  query: string
  onQueryChange: (query: string) => void
  navigate: NavigateFunction
  closeDialog: () => void
  streams: WorkspaceStream[]
  streamMemberships: StreamMember[]
  users?: User[]
  currentUserId?: string | null
  dmPeers?: Array<{ userId: string; streamId: string }>
}

export interface ModeResult {
  items: QuickSwitcherItem[]
  isLoading?: boolean
  emptyMessage?: string
  header?: React.ReactNode
  isFilterSelectActive?: boolean
  closeFilterSelect?: () => void
}
