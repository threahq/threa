import { Link } from "react-router-dom"
import { LoaderCircle } from "@/components/icons"
import type { ActiveAgentSession } from "@threahq/types"
import { cn } from "@/lib/utils"
import { useTrace } from "@/contexts"
import { useAgentActivityForStream, useAgentSessionActivities } from "@/stores/agent-activity-store"

export function AgentActivityHeaderChip({
  workspaceId,
  streamId,
  compact = false,
}: {
  workspaceId: string | undefined
  streamId: string | undefined
  compact?: boolean
}) {
  const sessions = useAgentActivityForStream(workspaceId, streamId)
  const entries = useAgentSessionActivities(
    workspaceId,
    sessions.map((session) => session.sessionId)
  )
  return <AgentRunningChip entries={entries} compact={compact} />
}

export function AgentRunningChip({
  entries,
  compact = false,
}: {
  entries: readonly ActiveAgentSession[]
  compact?: boolean
}) {
  const summary = entries
  const { getTraceUrl } = useTrace()

  if (summary.length === 0) return null

  const target = summary[0]
  const stepCount = target.stepCount ?? 0
  const single = summary.length === 1
  const label = single ? target.personaName : `${summary.length} agents working`
  const ariaLabel = single
    ? `${target.personaName} is working — open agent trace`
    : `${summary.length} agents working — open agent trace`

  const focusRing = "focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"

  if (compact) {
    return (
      <Link
        to={getTraceUrl(target.sessionId)}
        aria-label={ariaLabel}
        className={cn("inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-gold", focusRing)}
      >
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
      </Link>
    )
  }

  return (
    <Link
      to={getTraceUrl(target.sessionId)}
      aria-label={ariaLabel}
      className={cn(
        "inline-flex h-8 min-w-0 shrink-0 items-center gap-2 rounded-control px-1 text-xs font-semibold text-foreground",
        focusRing
      )}
    >
      <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-gold" aria-hidden="true" />
      <span className="truncate">{label}</span>
      {single && stepCount > 0 && (
        <span className="font-normal tabular-nums text-muted-foreground">
          {stepCount} step{stepCount === 1 ? "" : "s"}
        </span>
      )}
    </Link>
  )
}
