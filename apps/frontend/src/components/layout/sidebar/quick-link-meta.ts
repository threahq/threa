import {
  Bell,
  SavedIcon,
  MemoryIcon,
  CalendarClock,
  Compass,
  File,
  BoardIcon,
  AgendaIcon,
  Paperclip,
  Tag,
  type LucideIcon,
  DraftIcon,
} from "@/components/icons"
import type { SidebarQuickLinkKey } from "@threahq/types"

export const QUICK_LINK_META: Record<SidebarQuickLinkKey, { label: string; icon: LucideIcon }> = {
  board: { label: "Board", icon: BoardIcon },
  drafts: { label: "Drafts", icon: DraftIcon },
  saved: { label: "Saved", icon: SavedIcon },
  streams: { label: "Streams", icon: Compass },
  files: { label: "Files", icon: Paperclip },
  docs: { label: "Docs", icon: File },
  scheduled: { label: "Scheduled", icon: CalendarClock },
  agenda: { label: "Agent agenda", icon: AgendaIcon },
  memory: { label: "Memory", icon: MemoryIcon },
  labels: { label: "Labels", icon: Tag },
  activity: { label: "Activity", icon: Bell },
}
