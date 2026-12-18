import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { LayoutGrid, MessageSquareText } from "lucide-react"
import type { SidebarActionItem } from "@/components/layout/sidebar/sidebar-actions"
import { afterOverlayHistory } from "@/components/ui/history-back-close"
import { DEEP_LINK_PARAM } from "@/contexts/panel-context"
import { STREAM_VIEWS, withStreamView, type StreamView } from "@/lib/board/stream-view"
import { cn } from "@/lib/utils"

const VIEW_LABELS: Record<StreamView, string> = { timeline: "Timeline", board: "Board" }
const VIEW_ICONS = { timeline: MessageSquareText, board: LayoutGrid } as const

export function useStreamViewHref(streamId: string, ownsDeepLink: boolean): (view: StreamView) => string {
  const { pathname } = useLocation()
  const [searchParams] = useSearchParams()
  return (view) => {
    const params = withStreamView(searchParams, streamId, view)
    if (view === "board" && ownsDeepLink) params.delete(DEEP_LINK_PARAM)
    const search = params.toString()
    return search ? `${pathname}?${search}` : pathname
  }
}

export function useStreamViewMenuActions(
  streamId: string,
  view: StreamView,
  ownsDeepLink: boolean
): SidebarActionItem[] {
  const hrefOf = useStreamViewHref(streamId, ownsDeepLink)
  return STREAM_VIEWS.map((option) => ({
    id: `stream-view-${option}`,
    label: VIEW_LABELS[option],
    icon: VIEW_ICONS[option],
    href: hrefOf(option),
    replace: true,
    checked: option === view,
  }))
}

interface StreamViewSwitchProps {
  streamId: string
  view: StreamView
  ownsDeepLink: boolean
  inSheet?: boolean
  onCloseSheet?: () => void
}

export function StreamViewSwitch({
  streamId,
  view,
  ownsDeepLink,
  inSheet = false,
  onCloseSheet,
}: StreamViewSwitchProps) {
  const hrefOf = useStreamViewHref(streamId, ownsDeepLink)
  const navigate = useNavigate()
  return (
    <div
      role="group"
      aria-label="Stream view"
      className={cn("flex shrink-0 gap-0.5 rounded-md bg-muted p-0.5", inSheet ? "w-full" : "items-center")}
    >
      {STREAM_VIEWS.map((option) => {
        const to = hrefOf(option)
        const current = option === view
        return (
          <Link
            key={option}
            to={to}
            replace
            aria-current={current ? "true" : undefined}
            onClick={(event) => {
              if (!onCloseSheet || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              onCloseSheet()
              afterOverlayHistory(() => navigate(to, { replace: true }))
            }}
            className={cn(
              "inline-flex items-center justify-center rounded-[0.3125rem] px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
              "aria-[current=true]:bg-background aria-[current=true]:text-foreground aria-[current=true]:shadow-sm",
              inSheet ? "h-10 flex-1 text-sm" : "h-7 [@media(pointer:coarse)]:h-10"
            )}
          >
            {VIEW_LABELS[option]}
          </Link>
        )
      })}
    </div>
  )
}
