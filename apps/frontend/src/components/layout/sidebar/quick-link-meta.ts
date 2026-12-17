import {
  Bell,
  Bookmark,
  Brain,
  CalendarClock,
  Compass,
  File,
  FileEdit,
  LayoutGrid,
  ListChecks,
  Paperclip,
  Tag,
  type LucideIcon,
} from "lucide-react"
import type { SidebarQuickLinkKey } from "@threahq/types"

export const QUICK_LINK_META: Record<SidebarQuickLinkKey, { label: string; icon: LucideIcon }> = {
  board: { label: "Board", icon: LayoutGrid },
  drafts: { label: "Drafts", icon: FileEdit },
  saved: { label: "Saved", icon: Bookmark },
  streams: { label: "Streams", icon: Compass },
  files: { label: "Files", icon: Paperclip },
  docs: { label: "Docs", icon: File },
  scheduled: { label: "Scheduled", icon: CalendarClock },
  agenda: { label: "Agent agenda", icon: ListChecks },
  memory: { label: "Memory", icon: Brain },
  labels: { label: "Labels", icon: Tag },
  activity: { label: "Activity", icon: Bell },
}
