import type { ReactNode, Ref } from "react"
import { BackIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { SidebarToggle } from "@/components/layout/sidebar-toggle"
import { SidePanelClose } from "@/components/ui/side-panel"
import { useInPaneDrawer, usePanel, useSidebar } from "@/contexts"
import { cn } from "@/lib/utils"
import { usePaneDragHandle } from "./pane-drop"
import { PaneFocusToggle } from "./pane-focus"
import { PanelTabStrip, usePanelCloseFocusLanding } from "./panel-tab-strip"
import { useHeaderTabbed } from "./use-header-tabbed"
import { ScrollFade } from "./scroll-fade"

interface PaneHeaderProps {
  workspaceId: string
  name: string
  title?: ReactNode
  subtitle?: ReactNode
  editingTitle?: boolean
  fixedTitle?: boolean
  tabLabels?: ReactNode
  splitsInPaneMenu?: boolean
  menu?: ReactNode
  closeLabel?: string
  measureRefs?: { header: Ref<HTMLElement>; leading: Ref<HTMLDivElement>; trailing: Ref<HTMLDivElement> }
  canFoldControls?: boolean
  scrollFade?: boolean
  className?: string
  children?: ReactNode
}

export function PaneHeader({
  workspaceId,
  name,
  title,
  subtitle,
  editingTitle,
  fixedTitle,
  tabLabels,
  splitsInPaneMenu,
  menu,
  closeLabel,
  measureRefs,
  canFoldControls,
  scrollFade = true,
  className,
  children,
}: PaneHeaderProps) {
  const { inFirstColumn, onRoute, canClosePanel, closePanel, shownPanes } = usePanel()
  const { isMobile, state: sidebarState } = useSidebar()
  const inDrawer = useInPaneDrawer()
  const tabbed = useHeaderTabbed()
  const closeRef = usePanelCloseFocusLanding()
  const dragHandle = usePaneDragHandle(workspaceId, name, !tabbed && !inDrawer && !isMobile && !editingTitle)

  return (
    <header ref={measureRefs?.header} className={cn("relative flex h-12 shrink-0 items-center gap-2 px-4", className)}>
      <div
        ref={measureRefs?.leading}
        className={cn(
          "flex shrink-0 items-center gap-2 transition-[margin] duration-200 ease-out empty:hidden",
          !isMobile && !inDrawer && inFirstColumn && sidebarState === "pinned" && "-mr-2"
        )}
      >
        {!inDrawer && (isMobile || inFirstColumn) && <SidebarToggle location="page" />}
        {!inDrawer && isMobile && !onRoute && (
          <Button variant="ghost" size="icon" className="shrink-0" onClick={closePanel} ref={closeRef}>
            <BackIcon className="h-4 w-4" />
            <span className="sr-only">Back</span>
          </Button>
        )}
      </div>
      {tabbed ? (
        <PanelTabStrip
          workspaceId={workspaceId}
          className="-ml-2"
          labels={tabLabels}
          splitsInPaneMenu={splitsInPaneMenu}
          canFoldControls={canFoldControls}
        />
      ) : (
        title !== undefined &&
        (subtitle === undefined ? (
          <div className={cn("flex flex-1 items-center gap-2", !fixedTitle && "min-w-0")} {...dragHandle}>
            {title}
          </div>
        ) : (
          <div className={cn("flex flex-1 flex-col justify-center", !fixedTitle && "min-w-0")} {...dragHandle}>
            <div className="flex h-7 min-w-0 items-center gap-2">{title}</div>
            <div className="flex h-4 min-w-0 items-center gap-3 empty:hidden">{subtitle}</div>
          </div>
        ))
      )}
      {children}
      <div ref={measureRefs?.trailing} className="flex shrink-0 items-center gap-1 empty:hidden">
        {menu}
        <PaneFocusToggle />
        {!isMobile &&
          !inDrawer &&
          (canClosePanel ? (
            <SidePanelClose onClose={closePanel} ref={closeRef} aria-label={closeLabel} />
          ) : (
            shownPanes > 1 && <span aria-hidden className="h-8 w-8 shrink-0" />
          ))}
      </div>
      {scrollFade && <ScrollFade />}
    </header>
  )
}
