import { memo, useEffect, useRef, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import type { ActiveAgentSession, ThreadSummary } from "@threahq/types"
import type { ScopeDraftPreview } from "@/hooks"
import { useTrace } from "@/contexts"
import { getStepInlineLabel } from "@/lib/step-config"
import { cn } from "@/lib/utils"
import { useAgentActivityForAnchor } from "@/stores/agent-activity-store"
import { ThreadCard } from "./thread-card"

interface ThreadSlotProps {
  anchorId: string
  streamId: string
  hideSessionCards?: boolean
  replyCount: number
  threadId?: string | null
  summary?: ThreadSummary
  workspaceId: string
  draft?: ScopeDraftPreview | null
  draftPanelId?: string | null
  hostArchived?: boolean
}

export const ThreadSlot = memo(function ThreadSlot({
  anchorId,
  streamId,
  hideSessionCards = false,
  replyCount,
  threadId,
  summary,
  workspaceId,
  draft,
  draftPanelId,
  hostArchived = false,
}: ThreadSlotProps) {
  const sessions = useAgentActivityForAnchor(workspaceId, anchorId)
  const activity = sessions.find((s) => s.streamId !== streamId) ?? (hideSessionCards ? sessions[0] : undefined)
  const hasActivity = !!activity
  const hasThread = replyCount > 0 && !!threadId
  const hasEmptyThread = replyCount === 0 && !!threadId && !hasActivity
  const cardPanelId = threadId ?? draftPanelId ?? null
  const hasDraft = !!draft && !!cardPanelId
  const showCard = hasThread || hasDraft || hasEmptyThread
  const visible = hasActivity || showCard

  const wasVisibleRef = useRef(visible)
  const hasSettledRef = useRef(false)
  const [animate, setAnimate] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      hasSettledRef.current = true
    }, 300)
    return () => window.clearTimeout(timer)
  }, [])
  useEffect(() => {
    const wasVisible = wasVisibleRef.current
    wasVisibleRef.current = visible
    if (visible && !wasVisible && hasSettledRef.current) {
      setAnimate(true)
      const timer = window.setTimeout(() => setAnimate(false), 550)
      return () => window.clearTimeout(timer)
    }
  }, [visible])

  if (!visible) return null

  return (
    <div className="relative mt-2">
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute left-0 top-[-4px] bottom-[-2px] w-[2px] overflow-hidden rounded-full",
          "origin-top bg-primary/70 transition-colors",
          animate && "animate-thread-grow"
        )}
      >
        {hasActivity && (
          <span
            aria-hidden
            className="absolute inset-x-0 top-0 h-5 animate-thread-weave bg-gradient-to-b from-transparent via-primary/90 to-transparent opacity-90"
          />
        )}
      </span>

      <CollapsibleRow open={hasActivity}>{activity ? <ThinkingRow activity={activity} /> : null}</CollapsibleRow>
      <CollapsibleRow open={showCard}>
        {showCard && cardPanelId ? (
          <ThreadCard
            replyCount={hasThread ? replyCount : 0}
            panelId={cardPanelId}
            workspaceId={workspaceId}
            summary={summary}
            draft={draft}
            isActive={hasActivity}
            ownsLeftLine={false}
            hostArchived={hostArchived}
          />
        ) : null}
      </CollapsibleRow>
    </div>
  )
})

function CollapsibleRow({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className="grid transition-[grid-template-rows] duration-[450ms] ease-out"
      style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
    >
      <div className="overflow-hidden">{children}</div>
    </div>
  )
}

function withTrailingEllipsis(text: string): string {
  return text.replace(/[.…\s]+$/u, "") + "…"
}

function ThinkingRow({ activity }: { activity: ActiveAgentSession }) {
  const { getTraceUrl } = useTrace()
  const label = activity.substep
    ? withTrailingEllipsis(activity.substep)
    : `is ${withTrailingEllipsis(getStepInlineLabel(activity.currentStepType ?? null).toLowerCase())}`

  return (
    <Link
      to={getTraceUrl(activity.sessionId)}
      className={cn(
        "group/thinking flex items-center py-1 pl-3 pr-2 text-xs italic",
        "text-primary/75 hover:text-primary transition-colors"
      )}
      aria-label={`${activity.personaName} ${label}`}
    >
      <span className="truncate max-w-[280px]">
        <span className="not-italic font-medium text-primary/95">{activity.personaName}</span>{" "}
        <span className="text-primary/65 group-hover/thinking:text-primary/90">{label}</span>
      </span>
    </Link>
  )
}
