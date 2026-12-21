import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { OpenInAppIcon, CornerUpLeft, LoaderCircle, RotateCcw, X } from "@/components/icons"
import {
  AuthorTypes,
  SubagentStatuses,
  type StreamEvent,
  type SubagentCreatedEventPayload,
  type SubagentStatus,
  type SubagentStatusChangedEventPayload,
  type SubagentSummary,
  type ThreadSummary,
} from "@threahq/types"
import { subagentsApi } from "@/api"
import { usePanel } from "@/contexts"
import { useActors } from "@/hooks"
import { agentOutcomeKeys } from "@/hooks/use-agent-outcomes"
import { formatRelativeTime, formatTime } from "@/lib/dates"
import { modelDisplayName } from "@/lib/model-display"
import { getStepInlineLabel } from "@/lib/step-config"
import {
  resolveSubagentCardState,
  subagentFailureLabel,
  subagentRunState,
  SUBAGENT_STATE_LABEL,
  SUBAGENT_TERMINAL,
} from "@/lib/subagent-display"
import { cn } from "@/lib/utils"
import { RunStateIcon } from "@/components/run-state-icon"
import { useAgentActivityForAnchor } from "@/stores/agent-activity-store"
import {
  TimelineCardActionDrawer,
  TimelineCardContextMenu,
  TimelineCardQuickActions,
  type TimelineCardAction,
  useTimelineCardActionSurface,
} from "./timeline-card-actions"

type SubagentCardPayload = SubagentCreatedEventPayload & {
  threadId?: string
  replyCount?: number
  threadSummary?: ThreadSummary
}

interface SubagentEventProps {
  event: StreamEvent
  workspaceId: string
  statusPatch?: StreamEvent
  runFallback?: SubagentSummary
  isThreadParent?: boolean
}

export function SubagentEvent({ event, workspaceId, statusPatch, runFallback, isThreadParent }: SubagentEventProps) {
  const { getActorName } = useActors(workspaceId)
  const anchoredSessions = useAgentActivityForAnchor(workspaceId, event.id)
  const { getPanelUrl } = usePanel()
  const queryClient = useQueryClient()
  const [optimisticallyCancelled, setOptimisticallyCancelled] = useState(false)
  const [optimisticallyRequeued, setOptimisticallyRequeued] = useState(false)
  const requeuePatchIdRef = useRef<string | undefined>(undefined)
  const [cancelling, setCancelling] = useState(false)
  const [requeueing, setRequeueing] = useState(false)
  const actionSurface = useTimelineCardActionSurface()

  useEffect(() => {
    if (optimisticallyRequeued && statusPatch?.id !== requeuePatchIdRef.current) setOptimisticallyRequeued(false)
  }, [optimisticallyRequeued, statusPatch?.id])

  const payload = event.payload as SubagentCardPayload | undefined
  if (!payload) return null

  const patchPayload = statusPatch?.payload as SubagentStatusChangedEventPayload | undefined
  const settled: { status: SubagentStatus; statusNote?: string | null } | undefined =
    patchPayload ?? (runFallback ? { status: runFallback.status, statusNote: runFallback.statusNote } : undefined)
  let status: SubagentStatus = settled?.status ?? SubagentStatuses.ACTIVE
  if (optimisticallyCancelled) status = SubagentStatuses.CANCELLED
  else if (optimisticallyRequeued) status = SubagentStatuses.ACTIVE
  const optimisticFlip = optimisticallyCancelled || optimisticallyRequeued

  const personaName = getActorName(payload.personaId, AuthorTypes.PERSONA)
  const runActivity = anchoredSessions.find(
    (session) => session.streamId !== event.streamId && session.personaName === personaName
  )

  const state = resolveSubagentCardState({
    status,
    hasLiveSession: !!runActivity && !optimisticFlip,
    lastAgentMessageAt: optimisticFlip ? null : patchPayload?.lastAgentMessageAt,
    threadSummary: payload.threadSummary,
  })
  const terminal = SUBAGENT_TERMINAL.has(status)

  const modelLabel = modelDisplayName(payload.model)
  const replyCount = payload.replyCount ?? 0
  const replies = replyCount > 0 ? `${replyCount} ${replyCount === 1 ? "reply" : "replies"}` : null
  const patchAt = statusPatch ? new Date(statusPatch.createdAt) : null

  const metaParts: Array<string | null> = []
  switch (state) {
    case "working":
      metaParts.push(
        modelLabel,
        runActivity ? (runActivity.substep ?? getStepInlineLabel(runActivity.currentStepType ?? null)) : null
      )
      break
    case "starting":
      metaParts.push(
        modelLabel,
        patchPayload?.lastAgentMessageAt
          ? formatRelativeTime(new Date(patchPayload.lastAgentMessageAt), new Date(), undefined, { terse: true })
          : "starting…"
      )
      break
    case "waiting":
      metaParts.push(
        `${modelLabel} asked a question`,
        patchPayload?.lastAgentMessageAt
          ? formatRelativeTime(new Date(patchPayload.lastAgentMessageAt), new Date(), undefined, { terse: true })
          : null,
        replies
      )
      break
    case "completed":
      metaParts.push(
        modelLabel,
        patchAt ? `finished ${formatRelativeTime(patchAt, new Date(), undefined, { terse: true })}` : null,
        replies
      )
      break
    case "failed":
      metaParts.push(modelLabel, subagentFailureLabel(settled?.statusNote))
      break
    case "cancelled":
      metaParts.push(
        modelLabel,
        statusPatch ? `Cancelled by ${getActorName(statusPatch.actorId ?? null, statusPatch.actorType ?? null)}` : null,
        patchAt ? formatTime(patchAt) : null
      )
      break
    case "expired":
      metaParts.push(modelLabel, "idle too long")
      break
  }
  const meta = metaParts.filter((part): part is string => !!part)

  const threadHref = isThreadParent ? null : getPanelUrl(payload.threadStreamId)

  async function handleCancel() {
    if (!payload || cancelling || terminal) return
    setCancelling(true)
    try {
      const { cancelled } = await subagentsApi.cancel(workspaceId, payload.subagentId)
      if (cancelled) setOptimisticallyCancelled(true)
      else toast.info("This subagent already finished")
      await queryClient.invalidateQueries({ queryKey: agentOutcomeKeys.all })
    } catch {
      toast.error("Couldn't cancel the subagent")
    } finally {
      setCancelling(false)
    }
  }

  async function handleRequeue() {
    if (!payload || requeueing || !terminal) return
    setRequeueing(true)
    try {
      const { requeued } = await subagentsApi.requeue(workspaceId, payload.subagentId)
      if (requeued) {
        requeuePatchIdRef.current = statusPatch?.id
        setOptimisticallyRequeued(true)
      } else {
        toast.info("This subagent is no longer failed or expired")
      }
      await queryClient.invalidateQueries({ queryKey: agentOutcomeKeys.all })
    } catch (error) {
      const conflict = (error as { code?: string })?.code === "SUBAGENT_ALREADY_ACTIVE"
      if (conflict) toast.info("Another subagent is already running in this stream")
      else toast.error("Couldn't restart the subagent")
    } finally {
      setRequeueing(false)
    }
  }

  const actions: TimelineCardAction[] = []
  if (threadHref) {
    if (state === "waiting") {
      actions.push({ id: "answer", label: "Answer in thread", icon: CornerUpLeft, href: threadHref, quick: true })
    } else if (state === "completed") {
      actions.push({ id: "view-result", label: "View result", icon: OpenInAppIcon, href: threadHref, quick: true })
    } else {
      actions.push({ id: "thread", label: "Open thread", icon: CornerUpLeft, href: threadHref, quick: true })
    }
  }
  if (state === "failed" || state === "expired") {
    actions.push({
      id: "requeue",
      label: requeueing ? "Restarting…" : "Try again",
      icon: requeueing ? LoaderCircle : RotateCcw,
      onSelect: handleRequeue,
      disabled: requeueing,
      loading: requeueing,
      quick: true,
      separatorBefore: actions.length > 0,
    })
  }
  if (!terminal) {
    actions.push({
      id: "cancel",
      label: cancelling ? "Cancelling…" : "Cancel subagent",
      icon: cancelling ? LoaderCircle : X,
      onSelect: handleCancel,
      disabled: cancelling,
      loading: cancelling,
      variant: "destructive",
      separatorBefore: actions.length > 0,
    })
  }

  const body = (
    <>
      <RunStateIcon state={subagentRunState(state)} label={SUBAGENT_STATE_LABEL[state]} />

      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "truncate text-[13px] font-medium",
            state === "cancelled" ? "text-muted-foreground line-through" : "text-foreground/90"
          )}
        >
          {payload.title}
        </p>
        <p className="mt-0.5 flex min-w-0 gap-3 text-[11px] text-muted-foreground">
          {meta.map((part, index) => (
            <span key={index} className="min-w-0 truncate">
              {part}
            </span>
          ))}
        </p>
      </div>
    </>
  )

  const surfaceClass = cn(
    "flex items-center gap-3 rounded-surface border px-3 py-2 transition-colors",
    terminal ? "border-border/60 bg-muted/20" : "border-border bg-muted/40",
    state === "waiting" && "border-primary/35 bg-primary/[0.06]"
  )

  const card = (
    <div
      className={cn(
        "group reveal-host relative px-timeline-gutter py-1.5",
        actionSurface.isTouchInput && "select-none",
        actionSurface.longPress.isPressed && "opacity-70 transition-opacity duration-100"
      )}
      {...(actionSurface.touchCapable ? actionSurface.longPress.handlers : {})}
    >
      {threadHref ? (
        <Link
          to={threadHref}
          draggable={false}
          aria-label={`${payload.title} — ${SUBAGENT_STATE_LABEL[state]}`}
          className={cn(surfaceClass, "hover:border-border hover:bg-muted/60")}
        >
          {body}
        </Link>
      ) : (
        <div className={surfaceClass}>{body}</div>
      )}
      <TimelineCardQuickActions actions={actions} />
    </div>
  )

  return (
    <>
      <TimelineCardContextMenu actions={actions} disabled={actionSurface.isTouchInput}>
        {card}
      </TimelineCardContextMenu>
      {actionSurface.touchCapable && (
        <TimelineCardActionDrawer
          open={actionSurface.drawerOpen}
          onOpenChange={actionSurface.setDrawerOpen}
          actions={actions}
          title={payload.title}
          subtitle={meta.join(", ")}
        />
      )}
    </>
  )
}
