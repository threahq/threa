import { Link } from "react-router-dom"
import { Anchor, CornerUpLeft } from "@/components/icons"
import { usePanel } from "@/contexts"
import { useAsideAnchor } from "@/hooks/use-aside-anchor"
import { useStreamName } from "@/hooks/use-stream-name"
import { panelIdsOf } from "@/lib/panel-tabs"
import { cn } from "@/lib/utils"

interface AsideAnchorLineProps {
  workspaceId: string
  hostStreamId: string
  anchorId?: string | null
  variant?: "line" | "chip"
  compact?: boolean
}

export function AsideAnchorLine({
  workspaceId,
  hostStreamId,
  anchorId,
  variant = "line",
  compact = false,
}: AsideAnchorLineProps) {
  const { layout, hasTabs, getTabUrl } = usePanel()
  const hostName = useStreamName(workspaceId, hostStreamId, "breadcrumb")
  const anchored = useAsideAnchor(workspaceId, hostStreamId, anchorId)

  const prefix = anchored ? "Anchored to " : "Anchored in "
  const where = anchored ? `${anchored.author} at ${anchored.at}` : (hostName ?? "this conversation")
  const label = (
    <span className={compact ? "sr-only" : "min-w-0 truncate"}>
      <span className="sr-only">{prefix}</span>
      <span className={cn(anchored && "font-medium text-foreground/85")}>{where}</span>
    </span>
  )
  const title = compact ? `${prefix}${where}` : undefined
  const chipSize = compact ? "shrink-0" : "min-w-0 shrink"

  const onHostPage = hasTabs && panelIdsOf(layout).includes(hostStreamId)
  const chip = variant === "chip"
  const hostPaneHref = (messageId: string) => {
    const url = new URL(getTabUrl(hostStreamId), window.location.origin)
    url.searchParams.set("m", messageId)
    return `${url.pathname}${url.search}`
  }
  const to =
    onHostPage && anchorId
      ? hostPaneHref(anchorId)
      : `/w/${workspaceId}/s/${hostStreamId}${anchorId ? `?m=${anchorId}` : ""}`

  if (onHostPage && !anchorId) {
    return (
      <div
        data-testid="aside-anchor-line"
        title={title}
        className={cn(
          "flex items-center gap-1.5 text-[11px] text-muted-foreground",
          chip ? cn(chipSize, "rounded-control border px-2.5 py-1") : "h-7 shrink-0 border-b bg-primary/[0.025] px-3"
        )}
      >
        <Anchor className="h-3 w-3 shrink-0" aria-hidden />
        {label}
      </div>
    )
  }

  return (
    <Link
      to={to}
      data-testid="aside-anchor-line"
      title={title}
      className={cn(
        "group flex items-center gap-1.5 text-[11px] text-muted-foreground transition-colors",
        "hover:text-primary focus-visible:text-primary focus-visible:outline-hidden",
        chip
          ? cn(chipSize, "rounded-control border px-2.5 py-1 hover:border-primary/40 hover:bg-primary/[0.06]")
          : "h-7 min-w-0 shrink-0 border-b bg-primary/[0.025] px-3 hover:bg-primary/[0.06]"
      )}
    >
      <Anchor className="h-3 w-3 shrink-0" aria-hidden />
      {label}
      {!compact && (
        <CornerUpLeft
          className="h-3 w-3 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-primary"
          aria-hidden
        />
      )}
    </Link>
  )
}
