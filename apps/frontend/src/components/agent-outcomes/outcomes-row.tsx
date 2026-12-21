import { BotIcon, SquareTerminal, Timer, type LucideIcon } from "@/components/icons"
import { usePreferences } from "@/contexts"
import { useFormattedDate } from "@/hooks"
import { useStreamName } from "@/hooks/use-stream-name"
import { formatFutureTime } from "@/lib/dates"
import { RunStateIcon } from "@/components/run-state-icon"
import { cn } from "@/lib/utils"
import type { OutcomeItem } from "@/lib/agent-outcomes/items"

const KIND_ICON: Record<OutcomeItem["kind"], LucideIcon> = {
  follow_up: Timer,
  delegation: SquareTerminal,
  subagent: BotIcon,
}

interface OutcomesRowProps {
  workspaceId: string
  item: OutcomeItem
  isSelected: boolean
  onSelect: (id: string) => void
}

export function OutcomesRow({ workspaceId, item, isSelected, onSelect }: OutcomesRowProps) {
  const { preferences } = usePreferences()
  const { formatRelative } = useFormattedDate()
  const streamName = useStreamName(workspaceId, item.streamId, "noun")

  const occursAt = new Date(item.occursAt)
  const now = new Date()
  const timeLabel =
    occursAt.getTime() > now.getTime()
      ? formatFutureTime(occursAt, now, { timeFormat: preferences?.timeFormat })
      : formatRelative(occursAt, now, { terse: true })

  const Icon = KIND_ICON[item.kind]

  return (
    <button
      type="button"
      onClick={() => onSelect(item.id)}
      aria-current={isSelected}
      data-outcome-id={item.id}
      className={cn(
        "flex w-full items-center gap-3 rounded-control px-3 py-2 text-left transition-colors",
        isSelected ? "bg-accent" : "hover:bg-row-hover"
      )}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-center gap-2">
          <RunStateIcon state={item.runState} label={item.statusLabel} className="h-3.5 w-3.5" />
          <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
        </div>
        <div className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{streamName ?? "this stream"}</span>
          <span className="shrink-0">{timeLabel}</span>
        </div>
      </div>
    </button>
  )
}
