import { useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Clock, Check, LoaderCircle } from "@/components/icons"
import type { AgentFollowUpScheduledEventPayload, StreamEvent } from "@threahq/types"
import { Link, useSearchParams } from "react-router-dom"
import { agentFollowUpsApi } from "@/api"
import { MetaLine } from "@/components/ui/meta-line"
import { outcomesSearch } from "@/components/agent-outcomes"
import { useActors } from "@/hooks"
import { formatFireTime, formatFullDateTime } from "@/lib/dates"
import { cn } from "@/lib/utils"

interface FollowUpScheduledEventProps {
  event: StreamEvent
  workspaceId: string
  cancelledByEvent?: boolean
}

export function FollowUpScheduledEvent({ event, workspaceId, cancelledByEvent = false }: FollowUpScheduledEventProps) {
  const { getActorName } = useActors(workspaceId)
  const [searchParams] = useSearchParams()
  const payload = event.payload as AgentFollowUpScheduledEventPayload | undefined
  const [optimisticallyCancelled, setOptimisticallyCancelled] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  if (!payload) return null

  const actorName = getActorName(event.actorId, event.actorType)
  const scheduledFor = new Date(payload.scheduledFor)
  const cancelled = cancelledByEvent || optimisticallyCancelled

  let statusIcon: ReactNode = null
  if (cancelling) statusIcon = <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
  else if (cancelled) statusIcon = <Check className="h-3 w-3" aria-hidden="true" />

  async function handleCancel() {
    if (!payload || cancelling || cancelled) return
    setCancelling(true)
    try {
      const { cancelled: didCancel } = await agentFollowUpsApi.cancel(workspaceId, payload.followUpId)
      if (didCancel) {
        setOptimisticallyCancelled(true)
      } else {
        toast.info("This follow-up already fired or was cancelled")
      }
    } catch {
      toast.error("Couldn't cancel the follow-up")
    } finally {
      setCancelling(false)
    }
  }

  return (
    <div className="px-timeline-gutter py-1.5">
      <div
        className={cn(
          "flex items-center gap-3 rounded-surface border px-3 py-2 transition-colors",
          cancelled ? "border-border/60 bg-muted/20" : "border-border bg-muted/40"
        )}
      >
        <span
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-control transition-colors",
            cancelled ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary"
          )}
        >
          <Clock className="h-4 w-4" aria-hidden="true" />
        </span>

        <div className="min-w-0 flex-1">
          <Link
            to={{
              search: outcomesSearch(searchParams, {
                streamIds: [event.streamId],
                state: "all",
                selectedOutcomeId: payload.followUpId,
              }),
            }}
            className={cn(
              "block truncate text-[13px] font-medium hover:underline",
              cancelled ? "text-muted-foreground line-through" : "text-foreground/90"
            )}
          >
            {payload.note}
          </Link>
          <p className="mt-0.5 text-[11px] text-muted-foreground" title={formatFullDateTime(scheduledFor)}>
            <MetaLine truncate parts={[actorName, `fires ${formatFireTime(scheduledFor)}`]} />
          </p>
        </div>

        <button
          type="button"
          onClick={handleCancel}
          aria-disabled={cancelled || cancelling}
          aria-busy={cancelling}
          aria-live="polite"
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-control px-1.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors",
            cancelled || cancelling ? "cursor-default" : "hover:bg-muted hover:text-foreground"
          )}
        >
          {statusIcon}
          {cancelled ? "Cancelled" : "Cancel"}
        </button>
      </div>
    </div>
  )
}
