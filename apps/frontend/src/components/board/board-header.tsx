import { BoardIcon } from "@/components/icons"
import { ScrollFade } from "@/components/panes"
import { PagePaneHeader, usePageHeaderFit } from "@/components/panes/page-pane-chrome"
import { useHeaderTabbed } from "@/components/panes/use-header-tabbed"
import { BoardFilterControls, BoardFilterLine } from "@/components/board/board-filters"
import type { BoardUnread } from "@/components/board/use-board-unread"
import { BoardViewSwitcher } from "@/components/board/board-view-switcher"
import { useSidebar } from "@/contexts"
import { useActiveBoardView } from "@/hooks/use-active-board-view"

const TITLE_WIDTH = 76
const VIEW_MIN_WIDTH = 80
const VIEW_MAX_WIDTH = 192
const FILTER_CONTROLS_WIDTH = 160

export function BoardHeader({ workspaceId, unread }: { workspaceId: string; unread: BoardUnread }) {
  const { isMobile } = useSidebar()
  const viewWidth = useHeaderTabbed() ? VIEW_MAX_WIDTH : VIEW_MIN_WIDTH
  const { fits, measureRefs } = usePageHeaderFit(viewWidth + FILTER_CONTROLS_WIDTH, TITLE_WIDTH, false)
  const { isHandPicked } = useActiveBoardView(workspaceId)
  const stacked = !isMobile && !fits
  const switcher = <BoardViewSwitcher workspaceId={workspaceId} />
  const controls = <BoardFilterControls workspaceId={workspaceId} unread={unread} />

  return (
    <>
      <PagePaneHeader
        workspaceId={workspaceId}
        icon={<BoardIcon className="h-5 w-5 shrink-0 text-muted-foreground max-[379px]:hidden" />}
        title="Board"
        titleAccessory={!stacked && switcher}
        measureRefs={measureRefs}
        canFoldControls={!stacked}
        scrollFade={!stacked && !isHandPicked}
      >
        {!stacked && controls}
      </PagePaneHeader>
      {(stacked || isHandPicked) && (
        <div className="relative shrink-0">
          {stacked && (
            <div className="flex items-center justify-between gap-2 px-4 pb-2">
              {switcher}
              {controls}
            </div>
          )}
          {isHandPicked && <BoardFilterLine workspaceId={workspaceId} />}
          <ScrollFade />
        </div>
      )}
    </>
  )
}
