import { useMemo, useRef } from "react"
import { SidePanel, SidePanelTitle } from "@/components/ui/side-panel"
import { TooltipProvider } from "@/components/ui/tooltip"
import { PaneHeader, PanelTabTitle, ScrollFade } from "@/components/panes"
import { createAsidePanelId, usePanel, useRevealReady } from "@/contexts"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { useAsideState } from "@/stores/aside-store"
import { useElementWidth } from "@/hooks/use-element-width"
import { foldHeaderControls, type FoldableControl } from "@/lib/pane-header-fold"
import { TAB_ACTIONS_WIDTH, tabRowReserve } from "@/lib/panel-tab-fit"
import { cn } from "@/lib/utils"
import { AsideAnchorLine } from "./aside-anchor-line"
import { ASIDE_META, AsideGlyph, AsidePrivateBadge } from "./aside-chrome"
import { AsideConversation } from "./aside-conversation"
import { AsideDrafts } from "./aside-drafts"
import { AsideSplitHandle } from "./aside-split-handle"
import { useAsideDraftSurface } from "./use-aside-draft-surface"
import { useAsideDrafts } from "./use-aside-drafts"
import { useAsideSplit } from "./use-aside-split"

const HEADER_GAP = 10
const TITLE_GAP = 8
const PRIVATE_WIDTH = 68
const PRIVATE_LOCK_WIDTH = 24
const ANCHOR_GLYPH_WIDTH = 34
const ANCHOR_MIN_WIDTH = 106
const DRAFT_COUNT_WIDTH = 56
const TITLE_MIN_WIDTH = 72

interface AsidePanelProps {
  workspaceId: string
  hostStreamId: string
  className?: string
}

export function AsidePanel({ workspaceId, hostStreamId, className }: AsidePanelProps) {
  const open = useAsideState()
  useRevealReady(true)
  if (open?.hostStreamId !== hostStreamId) return null
  return (
    <AsidePanelContent
      key={open.asideId}
      workspaceId={workspaceId}
      asideId={open.asideId}
      hostStreamId={hostStreamId}
      originScope={open.originScope}
      className={className}
    />
  )
}

function AsidePanelContent({
  workspaceId,
  asideId,
  hostStreamId,
  originScope,
  className,
}: AsidePanelProps & { asideId: string; originScope: string }) {
  const { tabbed, section, splits } = usePanel()
  const draftSurface = useAsideDraftSurface({ workspaceId, asideId, hostStreamId, originScope })
  const split = useAsideSplit(asideId, { reservedHeight: 1 })
  const streams = useWorkspaceStreams(workspaceId)
  const aside = useMemo(() => streams.find((stream) => stream.id === asideId), [streams, asideId])
  const drafts = useAsideDrafts(workspaceId, asideId)

  const headerRef = useRef<HTMLElement>(null)
  const headerWidth = useElementWidth(headerRef)
  const leadingRef = useRef<HTMLDivElement>(null)
  const leadingWidth = useElementWidth(leadingRef)
  const trailingRef = useRef<HTMLDivElement>(null)
  const trailingWidth = useElementWidth(trailingRef)
  const edges =
    32 + (leadingWidth > 0 ? leadingWidth + HEADER_GAP : 0) + (trailingWidth > 0 ? trailingWidth + HEADER_GAP : 0)
  const draftCount: FoldableControl<"drafts" | "anchor" | "private">[] =
    drafts.length > 0 ? [{ id: "drafts", width: DRAFT_COUNT_WIDTH + HEADER_GAP }] : []
  const folded = tabbed
    ? foldHeaderControls(
        headerWidth,
        edges,
        draftCount,
        tabRowReserve(section?.ids.length ?? 0) + (splits.length > 0 ? TAB_ACTIONS_WIDTH : 0)
      )
    : foldHeaderControls(
        headerWidth,
        edges + PRIVATE_LOCK_WIDTH + ANCHOR_GLYPH_WIDTH + 2 * TITLE_GAP,
        [
          ...draftCount,
          { id: "anchor", width: ANCHOR_MIN_WIDTH - ANCHOR_GLYPH_WIDTH },
          { id: "private", width: PRIVATE_WIDTH - PRIVATE_LOCK_WIDTH },
        ],
        TITLE_MIN_WIDTH
      )

  return (
    <SidePanel className={className} data-testid="aside-panel" data-aside-id={asideId} data-editor-zone="panel">
      <TooltipProvider delayDuration={300}>
        <PaneHeader
          workspaceId={workspaceId}
          name="Aside"
          className="gap-2.5"
          closeLabel="Close aside"
          measureRefs={{ header: headerRef, leading: leadingRef, trailing: trailingRef }}
          canFoldControls={tabbed && folded.size < draftCount.length}
          title={
            <>
              <SidePanelTitle
                className={cn("flex items-center gap-2.5", folded.has("anchor") ? "min-w-0" : "shrink-0")}
                style={
                  folded.has("anchor")
                    ? undefined
                    : { maxWidth: `min(50%, calc(100% - ${PRIVATE_WIDTH + ANCHOR_MIN_WIDTH + 2 * TITLE_GAP}px))` }
                }
              >
                <AsideGlyph className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 truncate text-[13px] font-semibold tracking-tight">
                  <PanelTabTitle workspaceId={workspaceId} panelId={createAsidePanelId(hostStreamId)} />
                </span>
              </SidePanelTitle>
              <AsidePrivateBadge compact={folded.has("private")} />
              <AsideAnchorLine
                workspaceId={workspaceId}
                hostStreamId={hostStreamId}
                anchorId={aside?.parentAnchorId}
                variant="chip"
                compact={folded.has("anchor")}
              />
            </>
          }
        >
          {drafts.length > 0 && !folded.has("drafts") && (
            <span className={ASIDE_META}>
              {drafts.length} {drafts.length === 1 ? "draft" : "drafts"}
            </span>
          )}
        </PaneHeader>
      </TooltipProvider>
      {tabbed && (
        <AsideAnchorLine workspaceId={workspaceId} hostStreamId={hostStreamId} anchorId={aside?.parentAnchorId} />
      )}
      <div ref={split.containerRef} className="flex min-h-0 flex-1 flex-col">
        <div className="relative flex shrink-0 flex-col">
          <AsideDrafts
            workspaceId={workspaceId}
            asideId={asideId}
            surface={draftSurface}
            style={draftSurface.openScope ? { height: split.height } : undefined}
          />
          {!draftSurface.openScope && <ScrollFade />}
        </div>
        {draftSurface.openScope && <AsideSplitHandle split={split} />}
        <div className="relative min-h-0 flex-1">
          <AsideConversation
            workspaceId={workspaceId}
            asideId={asideId}
            aside={aside}
            autoFocus={!draftSurface.openScope}
            onInsertAgentBlock={draftSurface.insertAgentBlock}
          />
        </div>
      </div>
    </SidePanel>
  )
}
