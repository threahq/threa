import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import type { StreamEvent } from "@threahq/types"
import { useTrace } from "@/contexts"
import { RelativeTime } from "@/components/relative-time"
import { findVisibleZoneEditor, focusAtEnd } from "@/hooks"
import { StopSessionButton, RedirectSessionButton } from "@/components/trace/session-action-buttons"
import { SessionEffectGrid } from "./session-effect-grid"
import { LiveSessionEffectGrid } from "./live-session-effect-grid"
import { useAgentSessionActivity } from "@/stores/agent-activity-store"
import { deriveSessionStatus, buildSessionStatusConfig, sessionEffectsFor } from "./agent-session-status"

const REDIRECT_HINT_MS = 5000

interface AgentSessionEventProps {
  events: StreamEvent[]
  workspaceId: string
  sessionVersion?: number
  onStopSession?: (sessionId: string) => void
  onRedirect?: () => void
}

export function AgentSessionEvent({
  events,
  workspaceId,
  sessionVersion,
  onStopSession,
  onRedirect,
}: AgentSessionEventProps) {
  const { getTraceUrl } = useTrace()
  const derived = deriveSessionStatus(events)
  const { status, sessionId, startedPayload } = derived

  const live = useAgentSessionActivity(workspaceId, sessionId)
  const liveSubstep = live?.substep ?? null

  const { described: describedEffects, markerCount } = sessionEffectsFor(derived)

  const config = buildSessionStatusConfig(derived, { live, markerEffectCount: markerCount })

  const [redirectHintVisible, setRedirectHintVisible] = useState(false)
  const redirectHintTimer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (redirectHintTimer.current !== null) window.clearTimeout(redirectHintTimer.current)
    },
    []
  )

  if (!sessionId) return null

  const handleRedirect = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (onRedirect) {
      onRedirect()
    } else {
      const editor = findVisibleZoneEditor(e.currentTarget.closest<HTMLElement>("[data-editor-zone]"))
      if (!editor) return
      focusAtEnd(editor)
    }

    if (redirectHintTimer.current !== null) window.clearTimeout(redirectHintTimer.current)
    setRedirectHintVisible(true)
    redirectHintTimer.current = window.setTimeout(() => setRedirectHintVisible(false), REDIRECT_HINT_MS)
  }

  const showSessionActions = status === "running"
  const inFlight = status === "running" || status === "retrying"
  const showRedirectHint = showSessionActions && redirectHintVisible
  const showLiveSubstep = (status === "running" || status === "retrying") && !!liveSubstep
  const personaName = startedPayload?.personaName ?? "The agent"

  return (
    <div className="py-3">
      <Link
        to={getTraceUrl(sessionId)}
        className="group flex items-center gap-3 px-3.5 py-2.5 rounded-[10px] text-[13px] transition-all duration-150 no-underline"
        style={{
          background: config.bgColor,
          border: `1px solid ${config.borderColor}`,
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = config.hoverBgColor
          if (status === "completed") {
            e.currentTarget.style.borderColor = "hsl(var(--primary) / 0.3)"
          }
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = config.bgColor
          e.currentTarget.style.borderColor = config.borderColor
        }}
      >
        {config.icon}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <div
              className="min-w-0 truncate font-medium"
              style={config.titleColor ? { color: config.titleColor } : undefined}
            >
              {config.title}
            </div>
            {sessionVersion != null && sessionVersion > 1 && (
              <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                Version {sessionVersion}
              </span>
            )}
          </div>
          {showRedirectHint && (
            <div className="mt-0.5 min-w-0 truncate text-[11px] italic text-primary/90 animate-in fade-in-50 duration-200">
              {personaName} will fold your message into the current work
            </div>
          )}
          {!showRedirectHint && showLiveSubstep && (
            <div className="mt-0.5 flex items-center gap-1.5 min-w-0 text-[11px]">
              <span aria-hidden className="relative inline-flex h-1.5 w-1.5 shrink-0">
                <span className="absolute inset-0 rounded-full bg-primary opacity-60 animate-activity-pulse" />
                <span className="relative inline-block h-1.5 w-1.5 rounded-full bg-primary" />
              </span>
              <span
                key={liveSubstep}
                className="min-w-0 flex-1 truncate italic text-foreground/90 animate-in fade-in-50 duration-200"
              >
                {liveSubstep}
              </span>
              {config.subtitle && (
                <>
                  <span aria-hidden className="shrink-0 text-muted-foreground/40">
                    ·
                  </span>
                  <span className="shrink-0 text-muted-foreground/70">{config.subtitle}</span>
                </>
              )}
            </div>
          )}
          {!showRedirectHint && !showLiveSubstep && (
            <div className="mt-0.5 min-w-0 truncate text-[11px] text-muted-foreground">
              {config.subtitle || "\u00a0"}
            </div>
          )}
        </div>
        {showSessionActions ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <RedirectSessionButton onClick={handleRedirect} stopPropagation />
            {onStopSession && <StopSessionButton onClick={() => onStopSession(sessionId)} stopPropagation />}
          </div>
        ) : (
          <div className="shrink-0 text-[11px]">
            {config.timestamp && (
              <RelativeTime date={config.timestamp} className="text-muted-foreground group-hover:hidden" />
            )}
            <span className="text-primary hidden group-hover:inline">Show trace and sources →</span>
          </div>
        )}
      </Link>
      {inFlight ? (
        <LiveSessionEffectGrid
          key={sessionId}
          workspaceId={workspaceId}
          sessionId={sessionId}
          priorEffects={describedEffects}
        />
      ) : (
        <SessionEffectGrid effects={describedEffects} />
      )}
    </div>
  )
}
