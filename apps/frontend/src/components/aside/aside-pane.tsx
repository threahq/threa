import { useMemo } from "react"
import { X } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ScrollFade } from "@/components/panes"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { closeAside } from "@/stores/aside-store"
import { streamFallbackLabel, streamLabel } from "@/lib/streams"
import { StreamTypes } from "@threahq/types"
import { AsideAnchorLine } from "./aside-anchor-line"
import { AsideConversation } from "./aside-conversation"
import { AsideDraftEditor } from "./aside-draft-editor"
import { AsideDraftTray } from "./aside-drafts"
import { AsideGlyph, AsidePrivateBadge } from "./aside-chrome"
import { useAsideDrafts } from "./use-aside-drafts"
import { useAsideDraftSurface } from "./use-aside-draft-surface"

interface AsidePaneProps {
  workspaceId: string
  asideId: string
  hostStreamId: string
  originScope: string
  autoFocus: boolean
}

export function AsidePane({ workspaceId, asideId, hostStreamId, originScope, autoFocus }: AsidePaneProps) {
  const draftSurface = useAsideDraftSurface({ workspaceId, asideId, hostStreamId, originScope })
  const streams = useWorkspaceStreams(workspaceId)
  const drafts = useAsideDrafts(workspaceId, asideId)
  const aside = useMemo(() => streams.find((stream) => stream.id === asideId), [streams, asideId])
  const title = aside ? streamLabel(aside) : streamFallbackLabel(StreamTypes.ASIDE, "generic")
  const open = draftSurface.openScope

  return (
    <div
      data-testid="aside-pane"
      data-aside-id={asideId}
      data-editor-zone="aside"
      data-view={open ? "draft" : "chat"}
      className="flex h-full min-h-0 flex-col border-t-2 border-primary/70 bg-card [--fade-surface:var(--card)]"
    >
      <TooltipProvider delayDuration={300}>
        <header className="flex h-11 shrink-0 items-center gap-2 pl-3 pr-1.5">
          <AsideGlyph className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          <h2 className="min-w-0 truncate text-[13px] font-semibold tracking-tight">{title}</h2>
          <AsidePrivateBadge />
          <span className="flex-1" />
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label="Close aside"
            onClick={closeAside}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </header>
      </TooltipProvider>
      {open ? (
        <AsideDraftEditor
          key={open}
          takeover
          workspaceId={workspaceId}
          scope={open}
          title={drafts.find((draft) => draft.scope === open)?.preview}
          onClose={draftSurface.closeDraft}
          onSendToComposer={draftSurface.sendToComposer}
          pendingAgentBlocks={draftSurface.pendingAgentBlocks}
          onPendingAgentBlocksConsumed={draftSurface.consumePendingAgentBlocks}
        />
      ) : (
        <>
          <AsideAnchorLine workspaceId={workspaceId} hostStreamId={hostStreamId} anchorId={aside?.parentAnchorId} />
          <div className="relative">
            <AsideDraftTray workspaceId={workspaceId} asideId={asideId} surface={draftSurface} />
            <ScrollFade />
          </div>
          <div className="relative min-h-0 flex-1">
            <AsideConversation
              workspaceId={workspaceId}
              asideId={asideId}
              aside={aside}
              autoFocus={autoFocus}
              onInsertAgentBlock={draftSurface.insertAgentBlock}
            />
          </div>
        </>
      )}
    </div>
  )
}
