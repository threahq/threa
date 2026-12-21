import { useCallback, useMemo } from "react"
import { LoaderCircle } from "@/components/icons"
import { StreamTypes, type AsideAnchoredEventPayload, type StreamEvent } from "@threahq/types"
import { useWorkspaceStreams, useWorkspaceUnreadState, type CachedUnreadState } from "@/stores/workspace-store"
import { useAgentActivityForStream } from "@/stores/agent-activity-store"
import { useAsideState } from "@/stores/aside-store"
import { useResumeAside } from "@/hooks/use-open-aside"
import { streamFallbackLabel, streamLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { formatRelativeTime } from "@/lib/dates"
import { cn } from "@/lib/utils"

const AsideGlyph = STREAM_ICONS[StreamTypes.ASIDE]

interface AsideAnchorEventProps {
  event: StreamEvent
  workspaceId: string
}

export type AsideAnchorAttention = "open" | "working" | "new" | "quiet"

export function resolveAttention(isOpen: boolean, working: boolean, unread: number): AsideAnchorAttention {
  if (isOpen) return "open"
  if (working) return "working"
  return unread > 0 ? "new" : "quiet"
}

export const ATTENTION_LABEL: Record<AsideAnchorAttention, string> = {
  open: "",
  working: " (Ariadne is working)",
  new: " (new reply)",
  quiet: "",
}

export function AsideAnchorEvent({ event, workspaceId }: AsideAnchorEventProps) {
  const payload = event.payload as AsideAnchoredEventPayload | undefined
  const asideId = payload?.asideId
  const streams = useWorkspaceStreams(workspaceId)
  const aside = useMemo(() => streams.find((stream) => stream.id === asideId), [streams, asideId])
  const open = useAsideState()
  const resume = useResumeAside()
  const pickUnread = useCallback((state: CachedUnreadState) => state.unreadCounts[asideId ?? ""] ?? 0, [asideId])
  const unread = useWorkspaceUnreadState(workspaceId, pickUnread) ?? 0
  const working = useAgentActivityForStream(workspaceId, asideId).length > 0
  if (!asideId || aside?.archivedAt) return null

  const isOpen = open?.asideId === asideId
  const attention = resolveAttention(isOpen, working, unread)
  const highlighted = attention === "new" || attention === "open"
  const title = aside ? streamLabel(aside) : streamFallbackLabel(StreamTypes.ASIDE, "generic")
  const age = formatRelativeTime(new Date(event.createdAt), new Date(), undefined, { terse: true })

  return (
    <button
      type="button"
      onClick={() =>
        resume({
          asideId,
          hostStreamId: event.streamId,
          ...(payload?.conversationId && { conversationId: payload.conversationId }),
        })
      }
      aria-label={`${isOpen ? "Open" : "Resume"} aside: ${title}${ATTENTION_LABEL[attention]}`}
      data-aside-id={asideId}
      data-state={isOpen ? "open" : "closed"}
      data-attention={attention}
      className={cn(
        "group flex w-full items-center gap-2 px-timeline-gutter py-1.5 text-left text-xs transition-colors",
        "hover:bg-primary/[0.04] focus-visible:bg-primary/[0.04] focus-visible:outline-none",
        isOpen && "bg-primary/[0.03]"
      )}
    >
      {attention === "working" ? (
        <LoaderCircle className="h-3 w-3 shrink-0 animate-spin text-muted-foreground/70" aria-hidden />
      ) : (
        <AsideGlyph
          className={cn(
            "h-3 w-3 shrink-0 transition-colors",
            highlighted ? "text-primary" : "text-muted-foreground/70 group-hover:text-primary"
          )}
          aria-hidden
        />
      )}
      <span
        className={cn(
          "min-w-0 shrink truncate transition-colors",
          highlighted ? "text-primary" : "text-muted-foreground group-hover:text-primary"
        )}
      >
        {title}
      </span>
      <span
        aria-hidden
        className={cn(
          "h-px min-w-4 flex-1 bg-gradient-to-r transition-opacity",
          highlighted
            ? "from-primary/70 to-primary/10"
            : "from-border to-border/20 group-hover:from-primary/50 group-hover:to-primary/10",
          !isOpen && "opacity-70 group-hover:opacity-100"
        )}
      />
      <span
        aria-hidden
        className={cn(
          "shrink-0 rounded-control px-2 py-px font-medium opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
          highlighted
            ? "bg-primary/10 text-primary"
            : "bg-muted text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary"
        )}
      >
        {isOpen ? "Open" : "Resume"}
      </span>
      <span className="shrink-0 text-muted-foreground">{age}</span>
    </button>
  )
}
