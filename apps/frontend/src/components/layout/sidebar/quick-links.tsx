import { RollingNumber } from "@/components/rolling-number"
import { memo, type ReactNode } from "react"
import { Link } from "react-router-dom"
import type { SidebarQuickLink, SidebarQuickLinkKey } from "@threahq/types"
import { QUICK_LINK_META } from "./quick-link-meta"
import { QUICK_LINKS_SECTION_ID } from "@threahq/types"
import { UnreadBadge } from "@/components/unread-badge"
import { useSidebar } from "@/contexts"
import { preloadPage } from "@/components/panes/page-routes"
import { pagePaneAt } from "@/lib/page-panes"
import { cn } from "@/lib/utils"
import { MoreDivider, SectionHeader } from "./sections"
import { useStreamRowPick } from "./stream-pick"

interface SidebarQuickLinksProps {
  workspaceId: string
  quickLinks: SidebarQuickLink[]
  boardHref: string
  isBoardPage: boolean
  boardUnreadStreamCount: number
  isDraftsPage: boolean
  draftCount: number
  isSavedPage: boolean
  savedCount: number
  isScheduledPage: boolean
  scheduledCount: number
  isActivityPage: boolean
  isMemoryPage: boolean
  isFilesPage: boolean
  isDocsPage: boolean
  isAgendaPage: boolean
  isLabelsPage: boolean
  isStreamsPage: boolean
  unreadActivityCount: number
}

type QuickLinkSignal = "count" | "badge" | null

interface QuickLinkItem {
  to: string
  isActive: boolean
  unreadCount: number
  signal: QuickLinkSignal
}

const SECTION_KEY = QUICK_LINKS_SECTION_ID
const DEFAULT_STATE = "open"

const MORE_KEY = `${QUICK_LINKS_SECTION_ID}:more`
const MORE_DEFAULT = "collapsed"

function signalSlot(signal: QuickLinkSignal, count: number): ReactNode {
  if (signal === null || count === 0) return null
  if (signal === "badge") return <UnreadBadge count={count} className="ml-auto" />
  return (
    <span className="ml-auto text-xs text-muted-foreground">
      (<RollingNumber value={count} />)
    </span>
  )
}

export const SidebarQuickLinks = memo(function SidebarQuickLinks({
  workspaceId,
  quickLinks,
  boardHref,
  isBoardPage,
  boardUnreadStreamCount,
  isDraftsPage,
  draftCount,
  isSavedPage,
  savedCount,
  isScheduledPage,
  scheduledCount,
  isActivityPage,
  isMemoryPage,
  isFilesPage,
  isDocsPage,
  isAgendaPage,
  isLabelsPage,
  isStreamsPage,
  unreadActivityCount,
}: SidebarQuickLinksProps) {
  const { collapseOnMobile, getSectionState, toggleSectionState } = useSidebar()
  const state = getSectionState(SECTION_KEY, DEFAULT_STATE)
  const moreState = getSectionState(MORE_KEY, MORE_DEFAULT)

  const itemByKey: Record<SidebarQuickLinkKey, QuickLinkItem> = {
    board: { to: boardHref, isActive: isBoardPage, unreadCount: boardUnreadStreamCount, signal: "count" },
    drafts: {
      to: `/w/${workspaceId}/drafts`,
      isActive: isDraftsPage,
      unreadCount: draftCount,
      signal: "count",
    },
    saved: {
      to: `/w/${workspaceId}/saved`,
      isActive: isSavedPage,
      unreadCount: savedCount,
      signal: "count",
    },
    streams: { to: `/w/${workspaceId}/streams`, isActive: isStreamsPage, unreadCount: 0, signal: null },
    files: { to: `/w/${workspaceId}/files`, isActive: isFilesPage, unreadCount: 0, signal: null },
    docs: { to: `/w/${workspaceId}/docs`, isActive: isDocsPage, unreadCount: 0, signal: null },
    agenda: { to: `/w/${workspaceId}/agenda`, isActive: isAgendaPage, unreadCount: 0, signal: null },
    scheduled: {
      to: `/w/${workspaceId}/scheduled`,
      isActive: isScheduledPage,
      unreadCount: scheduledCount,
      signal: "count",
    },
    memory: { to: `/w/${workspaceId}/memory`, isActive: isMemoryPage, unreadCount: 0, signal: null },
    labels: { to: `/w/${workspaceId}/labels`, isActive: isLabelsPage, unreadCount: 0, signal: null },
    activity: {
      to: `/w/${workspaceId}/activity`,
      isActive: isActivityPage,
      unreadCount: unreadActivityCount,
      signal: "badge",
    },
  }

  const isVisible = (link: SidebarQuickLink): boolean => {
    if (link.visibility === "show") return true
    if (link.visibility === "active") return itemByKey[link.key].unreadCount > 0
    return false
  }
  const visible = quickLinks.filter(isVisible)
  const folded = quickLinks.filter((link) => !isVisible(link))

  const activityVisible = visible.some((link) => link.key === "activity")
  const unreadAggregate = activityVisible ? unreadActivityCount : 0

  const isOpen = state === "open"
  const isMoreOpen = moreState === "open"

  if (visible.length === 0 && folded.length === 0) return null

  const renderLink = ({ key }: SidebarQuickLink) => (
    <QuickLinkRow key={key} linkKey={key} {...itemByKey[key]} onNavigate={collapseOnMobile} />
  )

  return (
    <div className="mb-2 space-y-1">
      <SectionHeader
        label="Quick links"
        state={state}
        onToggle={() => toggleSectionState(SECTION_KEY, DEFAULT_STATE)}
        unreadAggregate={unreadAggregate}
      />

      {isOpen && (
        <>
          {visible.map(renderLink)}
          {folded.length > 0 && (
            <MoreDivider
              isOpen={isMoreOpen}
              hiddenCount={folded.length}
              onToggle={() => toggleSectionState(MORE_KEY, MORE_DEFAULT)}
            />
          )}
          {isMoreOpen && folded.map(renderLink)}
        </>
      )}
    </div>
  )
})

const QuickLinkRow = memo(function QuickLinkRow({
  linkKey,
  to,
  isActive,
  unreadCount,
  signal,
  onNavigate,
}: QuickLinkItem & { linkKey: SidebarQuickLinkKey; onNavigate: () => void }) {
  const pickRow = useStreamRowPick()
  const { label, icon: Icon } = QUICK_LINK_META[linkKey]
  const pane = pagePaneAt(to.split("?")[0])!
  return (
    <Link
      to={to}
      onClick={(event) => {
        pickRow(event, pane)
        onNavigate()
      }}
      onPointerEnter={() => preloadPage(pane)}
      onFocus={() => preloadPage(pane)}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "flex items-center gap-2.5 rounded-control px-4 py-2 text-sm font-medium transition-colors",
        isActive ? "bg-primary/10" : "hover:bg-row-hover",
        !isActive && unreadCount === 0 && "text-muted-foreground"
      )}
    >
      <Icon className="h-4 w-4" />
      {label}
      {signalSlot(signal, unreadCount)}
    </Link>
  )
})
