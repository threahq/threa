import { type LucideIcon } from "@/components/icons"
import { StreamTypes } from "@threahq/types"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import type { SectionKey, UrgencyLevel } from "./types"

export const URGENCY_COLORS: Record<UrgencyLevel, string> = {
  mentions: "hsl(0 90% 55%)",
  ai: "hsl(var(--gold))",
  bot: "hsl(145 63% 45%)",
  activity: "hsl(210 100% 55%)",
  quiet: "transparent",
}

interface BadgeConfig {
  icon: LucideIcon
  color: string
}

export const BADGE_CONFIG: Record<string, BadgeConfig> = {
  channel: { icon: STREAM_ICONS[StreamTypes.CHANNEL], color: "text-[hsl(200_60%_50%)]" },
  scratchpad: { icon: STREAM_ICONS[StreamTypes.SCRATCHPAD], color: "text-primary" },
  dm: { icon: STREAM_ICONS[StreamTypes.DM], color: "text-muted-foreground" },
  doc: { icon: STREAM_ICONS[StreamTypes.DOC], color: "text-muted-foreground" },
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
    label: "Everything else",
    icon: "📂",
    compact: true,
    showPreviewOnHover: true,
  },
}
