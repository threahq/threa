import type { KnowledgeType } from "@threahq/types"
import { BookOpen, BookmarkIcon, CalendarClock, Compass, Lightbulb, ListChecks } from "lucide-react"

interface KnowledgeDisplay {
  icon: typeof BookOpen
  label: string
  className: string
}

export const KNOWLEDGE_TYPE_CONFIG: Record<string, KnowledgeDisplay> = {
  decision: {
    icon: Compass,
    label: "Decision",
    className: "text-muted-foreground",
  },
  learning: {
    icon: Lightbulb,
    label: "Learning",
    className: "text-muted-foreground",
  },
  procedure: {
    icon: ListChecks,
    label: "Procedure",
    className: "text-muted-foreground",
  },
  context: {
    icon: BookOpen,
    label: "Context",
    className: "text-muted-foreground",
  },
  reference: {
    icon: BookmarkIcon,
    label: "Reference",
    className: "text-muted-foreground",
  },
  action_item: {
    icon: CalendarClock,
    label: "Action item",
    className: "text-muted-foreground",
  },
} satisfies Record<KnowledgeType, KnowledgeDisplay>

export function getKnowledgeConfig(type: string) {
  return KNOWLEDGE_TYPE_CONFIG[type] ?? KNOWLEDGE_TYPE_CONFIG.context
}

export function memoLabel(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
