import { useNavigate } from "react-router-dom"
import { SidePanel, SidePanelTitle } from "@/components/ui/side-panel"
import { PaneHeader, PanelTabTitle } from "@/components/panes"
import {
  createContextPanelId,
  parseContextPanel,
  useCurrentPane,
  useDisplayedPanelLayout,
  useInPaneDrawer,
  usePanel,
} from "@/contexts"
import { memoDeepLink } from "@/lib/memo-url"
import { ContextCount, parseFilter, type Filter } from "./stream-context-chrome"
import { StreamContextGallery } from "./stream-context-gallery"
import { StreamContextIndexPanel } from "./stream-context-index-panel"
import { useStreamGallery } from "./use-stream-gallery"

interface StreamContextPaneProps {
  workspaceId: string
  streamId: string
  filter: string | null
  className?: string
}

export function StreamContextPane({ workspaceId, streamId, filter, className }: StreamContextPaneProps) {
  const { panelId, openPanel, openAtMessage } = usePanel()
  const navigate = useNavigate()
  const inDrawer = useInPaneDrawer()
  const gallery = useStreamGallery()
  const current = useCurrentPane()
  const overviewsOnShow = useDisplayedPanelLayout()
    .columns.flat()
    .map((section) => section.active)
    .filter((id) => parseContextPanel(id) !== null)
  const galleryOwner = current !== null && overviewsOnShow.includes(current) ? current : (overviewsOnShow[0] ?? null)
  const ownsGallery = inDrawer || galleryOwner === panelId
  const active = parseFilter(filter)

  const changeFilter = (value: Filter) =>
    openPanel(createContextPanelId(streamId, value === "all" ? null : value), { replace: true })

  const jumpToMessage = (messageId: string, inStreamId = streamId) => openAtMessage(inStreamId, messageId, inDrawer)

  return (
    <SidePanel className={className} data-editor-zone="panel" role="region" aria-label="In this stream">
      <StreamContextIndexPanel
        workspaceId={workspaceId}
        streamId={streamId}
        filter={active}
        onFilterChange={changeFilter}
        header={(total) => (
          <PaneHeader
            workspaceId={workspaceId}
            name="Overview"
            title={
              <>
                <SidePanelTitle className="min-w-0">
                  <PanelTabTitle workspaceId={workspaceId} panelId={createContextPanelId(streamId)} />
                </SidePanelTitle>
                <ContextCount total={total} />
              </>
            }
          />
        )}
        onJumpToMessage={jumpToMessage}
        onOpenThread={(threadId) => openPanel(threadId)}
        onOpenMemo={(memoId) => navigate(memoDeepLink(workspaceId, memoId))}
        onOpenGallery={gallery.openGallery}
      />
      {ownsGallery && (
        <StreamContextGallery
          workspaceId={workspaceId}
          streamId={streamId}
          selectedKey={gallery.selectedKey}
          onSelect={gallery.openGallery}
          onClose={gallery.closeGallery}
        />
      )}
    </SidePanel>
  )
}
