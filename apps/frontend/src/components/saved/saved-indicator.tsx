import { memo } from "react"
import { Archive, SavedIcon, Check } from "@/components/icons"
import type { SavedMessageView } from "@threahq/types"
import { cn } from "@/lib/utils"
import { ReminderBadge } from "./reminder-badge"

interface SavedIndicatorProps {
  saved: SavedMessageView | null
  className?: string
}

export const SavedIndicator = memo(function SavedIndicator({ saved, className }: SavedIndicatorProps) {
  if (!saved) return null

  if (saved.status === "done") {
    return (
      <span
        className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground/80", className)}
        title="You marked this message done — it's in your Done tab"
      >
        <Check className="h-3 w-3" />
        Done
      </span>
    )
  }

  if (saved.status === "archived") {
    return (
      <span
        className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground/80", className)}
        title="You archived this message — it's in your Archived tab"
      >
        <Archive className="h-3 w-3" />
        Archived
      </span>
    )
  }

  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title="You've saved this message">
        <SavedIcon className="h-3 w-3" />
        Saved
      </span>
      <ReminderBadge remindAt={saved.remindAt} reminderSentAt={saved.reminderSentAt} />
    </span>
  )
})
