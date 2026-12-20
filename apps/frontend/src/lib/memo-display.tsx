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
    className: "text-blue-600 dark:text-blue-400",
  },
  learning: {
    icon: Lightbulb,
    label: "Learning",
    className: "text-emerald-600 dark:text-emerald-400",
  },
  procedure: {
    icon: ListChecks,
    label: "Procedure",
    className: "text-amber-600 dark:text-amber-400",
  },
  context: {
    icon: BookOpen,
    label: "Context",
    className: "text-violet-600 dark:text-violet-400",
  },
  reference: {
    icon: BookmarkIcon,
    label: "Reference",
    className: "text-slate-600 dark:text-slate-400",
  },
  action_item: {
    icon: CalendarClock,
    label: "Action item",
    className: "text-rose-600 dark:text-rose-400",
  },
} satisfies Record<KnowledgeType, KnowledgeDisplay>

export function getKnowledgeConfig(type: string) {
  return KNOWLEDGE_TYPE_CONFIG[type] ?? KNOWLEDGE_TYPE_CONFIG.context
}

export function memoLabel(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
