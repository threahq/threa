import { useRef, type ComponentProps, type ReactNode } from "react"
import { Link, useNavigate } from "react-router-dom"
import { BackIcon } from "@/components/icons"
import { buttonVariants } from "@/components/ui/button"
import { usePanel, useSidebar } from "@/contexts"
import { useElementWidth } from "@/hooks/use-element-width"
import { hasHistoryBeneath } from "@/hooks/use-launch-ancestors"
import { pageTitleOf } from "@/lib/page-panes"
import { foldHeaderControls, PANE_TITLE_MIN_WIDTH } from "@/lib/pane-header-fold"
import { TAB_ACTIONS_WIDTH, tabRowReserve } from "@/lib/panel-tab-fit"
import { cn } from "@/lib/utils"
import { PaneHeader } from "./pane-header"
import { ScrollFade } from "./scroll-fade"
import { useHeaderTabbed } from "./use-header-tabbed"

type MeasureRefs = NonNullable<ComponentProps<typeof PaneHeader>["measureRefs"]>

const HEADER_PADDING = 32
const HEADER_GAP = 8
const BACK_WIDTH = 32
const PAGE_ICON_WIDTH = 20
const PAGE_SEARCH_FIELD_WIDTH = 272

export function PageBackLink({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate()
  return (
    <Link
      to={to}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        if (!hasHistoryBeneath()) return
        event.preventDefault()
        navigate(-1)
      }}
      className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "shrink-0")}
      aria-label={label}
    >
      <BackIcon className="h-4 w-4" />
    </Link>
  )
}

function useKeepsBack(): boolean {
  const { inFirstColumn, onRoute } = usePanel()
  const { isMobile } = useSidebar()
  return isMobile ? onRoute : inFirstColumn
}

export function usePageHeaderFit(
  controlsWidth: number,
  titleWidth = PANE_TITLE_MIN_WIDTH,
  hasBack = true
): { fits: boolean; tabbed: boolean; measureRefs: MeasureRefs } {
  const { section, splits } = usePanel()
  const tabbed = useHeaderTabbed()
  const keepsBack = useKeepsBack() && hasBack
  const headerRef = useRef<HTMLElement>(null)
  const headerWidth = useElementWidth(headerRef)
  const leadingRef = useRef<HTMLDivElement>(null)
  const leadingWidth = useElementWidth(leadingRef)
  const trailingRef = useRef<HTMLDivElement>(null)
  const trailingWidth = useElementWidth(trailingRef)

  const identityWidth = tabbed
    ? tabRowReserve(section?.ids.length ?? 0) + (splits.length > 0 ? TAB_ACTIONS_WIDTH : 0) - HEADER_GAP
    : titleWidth + (keepsBack ? BACK_WIDTH + HEADER_GAP : 0)
  const folded = foldHeaderControls(
    headerWidth,
    HEADER_PADDING +
      (leadingWidth > 0 ? leadingWidth + HEADER_GAP : 0) +
      (trailingWidth > 0 ? trailingWidth + HEADER_GAP : 0),
    [{ id: "controls", width: controlsWidth + HEADER_GAP }],
    identityWidth
  )
  return {
    fits: !folded.has("controls"),
    tabbed,
    measureRefs: { header: headerRef, leading: leadingRef, trailing: trailingRef },
  }
}

interface PagePaneHeaderProps {
  workspaceId: string
  back?: { to: string; label: string }
  icon?: ReactNode
  title?: ReactNode
  titleAccessory?: ReactNode
  measureRefs?: MeasureRefs
  canFoldControls?: boolean
  scrollFade?: boolean
  className?: string
  children?: ReactNode
}

export function PagePaneHeader({
  workspaceId,
  back,
  icon,
  title,
  titleAccessory,
  measureRefs,
  canFoldControls,
  scrollFade,
  className,
  children,
}: PagePaneHeaderProps) {
  const { panelId } = usePanel()
  const tabbed = useHeaderTabbed()
  const keepsBack = useKeepsBack()
  const backLink = keepsBack && back && <PageBackLink to={back.to} label={back.label} />

  return (
    <PaneHeader
      workspaceId={workspaceId}
      name={(panelId && pageTitleOf(panelId)) ?? ""}
      title={
        title !== undefined || icon !== undefined ? (
          <>
            {backLink}
            {icon}
            {title !== undefined && (
              <h1 className={cn("truncate font-semibold", titleAccessory && "shrink-0")}>{title}</h1>
            )}
            {titleAccessory}
          </>
        ) : undefined
      }
      fixedTitle={title === undefined}
      measureRefs={measureRefs}
      canFoldControls={canFoldControls}
      scrollFade={scrollFade}
      className={className}
    >
      {tabbed && titleAccessory}
      {children}
    </PaneHeader>
  )
}

interface PageSearchHeaderProps {
  workspaceId: string
  icon: ReactNode
  field: ReactNode
  actionsWidth?: number
  children?: ReactNode
}

export function PageSearchHeader({ workspaceId, icon, field, actionsWidth = 0, children }: PageSearchHeaderProps) {
  const { isMobile } = useSidebar()
  const { fits, tabbed, measureRefs } = usePageHeaderFit(PAGE_SEARCH_FIELD_WIDTH + actionsWidth, PAGE_ICON_WIDTH)
  const stacked = !isMobile && (tabbed || !fits)

  return (
    <PagePaneHeader
      workspaceId={workspaceId}
      back={{ to: `/w/${workspaceId}`, label: "Back to workspace" }}
      icon={icon}
      measureRefs={measureRefs}
      scrollFade={!stacked}
      className={cn(stacked && "mb-10")}
    >
      <div className={cn("flex items-center gap-2", stacked ? "absolute inset-x-4 top-12 h-8" : "min-w-0 flex-[3]")}>
        {field}
        {stacked && <ScrollFade />}
      </div>
      {children}
    </PagePaneHeader>
  )
}
