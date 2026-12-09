import { File, FileEdit, Hash, User, type LucideIcon } from "lucide-react"
import type { SectionKey, UrgencyLevel } from "./types"

export const URGENCY_COLORS: Record<UrgencyLevel, string> = {
  mentions: "hsl(0 90% 55%)",
  ai: "hsl(45 100% 50%)",
  bot: "hsl(145 63% 45%)",
  activity: "hsl(210 100% 55%)",
  quiet: "transparent",
}

interface BadgeConfig {
  icon: LucideIcon
  color: string
}

export const BADGE_CONFIG: Record<string, BadgeConfig> = {
  channel: { icon: Hash, color: "text-[hsl(200_60%_50%)]" },
  scratchpad: { icon: FileEdit, color: "text-primary" },
  dm: { icon: User, color: "text-muted-foreground" },
  doc: { icon: File, color: "text-muted-foreground" },
}

interface SmartSectionConfig {
  label: string
  icon: string
  compact: boolean
  showPreviewOnHover: boolean
}

export const SMART_SECTIONS: Record<SectionKey, SmartSectionConfig> = {
  important: {
    label: "Important",
    icon: "⚡",
    compact: false,
    showPreviewOnHover: false,
  },
  recent: {
    label: "Recent",
    icon: "🕐",
    compact: true,
    showPreviewOnHover: true,
  },
  other: {
    label: "Everything Else",
    icon: "📂",
    compact: true,
    showPreviewOnHover: true,
  },
}
