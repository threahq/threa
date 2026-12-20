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
    className: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800",
  },
  learning: {
    icon: Lightbulb,
    label: "Learning",
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800",
  },
  procedure: {
    icon: ListChecks,
    label: "Procedure",
    className: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800",
  },
  context: {
    icon: BookOpen,
    label: "Context",
    className: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-200 dark:border-violet-800",
  },
  reference: {
    icon: BookmarkIcon,
    label: "Reference",
    className: "bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800",
  },
  action_item: {
    icon: CalendarClock,
    label: "Action item",
    className: "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-800",
  },
} satisfies Record<KnowledgeType, KnowledgeDisplay>

export function getKnowledgeConfig(type: string) {
  return KNOWLEDGE_TYPE_CONFIG[type] ?? KNOWLEDGE_TYPE_CONFIG.context
}

export function memoLabel(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
