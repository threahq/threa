import { useContext, useMemo, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ArrowDownToLine, ArrowRight } from "@/components/icons"
import { usePanel, usePaneFocusLanding, createComposePanelId, parseComposeDraft } from "@/contexts"
import { AsideCoversPanesContext } from "@/components/aside/aside-presentation"
import { PaneFocusContext, useComposeSlot, type ComposeSlot } from "@/components/panes"
import { landFocus } from "@/components/layout/pane-shortcuts"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { EmojiText } from "@/components/workspace-emoji"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { cn } from "@/lib/utils"
import { COMPOSER_FRAME } from "./collapsed-composer-bar"
import { collapsedComposerPreview } from "@/lib/drafts/collapsed-composer-preview"
import { panelIdsOf } from "@/lib/panel-tabs"
import type { JSONContent } from "@threahq/types"

export interface ComposePane {
  id: string
  open: boolean
  slot: ComposeSlot | null
  close: () => void
  goTo: () => void
  expandHref: string | undefined
  sideHref: string | undefined
}

export function useComposePaneOpen(draftKey: string): boolean {
  const { layout } = usePanel()
  return panelIdsOf(layout).includes(createComposePanelId(draftKey))
}

export function useComposePaneDraftKeys(): ReadonlySet<string> {
  const { layout } = usePanel()
  const keys = JSON.stringify(panelIdsOf(layout).flatMap((id) => parseComposeDraft(id) ?? []))
  return useMemo(() => new Set<string>(JSON.parse(keys)), [keys])
}

export function usePaneLinks(
  panelId: string,
  offer: boolean
): { expandHref: string | undefined; sideHref: string | undefined } {
  const { hasTabs, getPanelUrl, getFocusedPanelUrl } = usePanel()
  const asideCoversPanes = useContext(AsideCoversPanesContext)
  const offered = offer && hasTabs && !asideCoversPanes
  return {
    expandHref: offered ? getFocusedPanelUrl(panelId) : undefined,
    sideHref: offered ? getPanelUrl(panelId) : undefined,
  }
}

export function useComposePane(draftKey: string, { claim, offer }: { claim: boolean; offer: boolean }): ComposePane {
  const { closeTab, setCurrentPane } = usePanel()
  const paneLanding = usePaneFocusLanding()
  const id = createComposePanelId(draftKey)
  const open = useComposePaneOpen(draftKey)
  const slot = useComposeSlot(draftKey, open && claim)
  const close = useStableCallback(() => {
    if (open) closeTab(id)
  })
  const goTo = useStableCallback(() => {
    setCurrentPane(id)
    landFocus(paneLanding, id)
  })
  return { id, open, slot, close, goTo, ...usePaneLinks(id, offer) }
}

export function ComposePanePortal({ id, slot, children }: { id: string; slot: ComposeSlot; children: ReactNode }) {
  const { setCurrentPane } = usePanel()
  return createPortal(
    <PaneFocusContext.Provider value={slot.paneFocus}>
      <div
        className="flex min-h-0 flex-1 flex-col"
        onClickCapture={() => setCurrentPane(id)}
        onFocusCapture={() => setCurrentPane(id)}
      >
        {children}
      </div>
    </PaneFocusContext.Provider>,
    slot.node
  )
}

export function ComposingInPaneBar({
  draft,
  onGoTo,
  onWriteHere,
}: {
  draft: JSONContent
  onGoTo: () => void
  onWriteHere: () => void
}) {
  const preview = useMemo(() => collapsedComposerPreview(draft), [draft])
  return (
    <div className={cn(COMPOSER_FRAME, "flex h-10 items-center gap-1 pr-1")}>
      <button
        type="button"
        aria-label="Go to draft"
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-l-surface pl-3 text-left text-sm text-muted-foreground hover:text-foreground"
        onClick={onGoTo}
      >
        <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
        <span className="min-w-0 flex-1 truncate">
          <EmojiText>{preview}</EmojiText>
        </span>
        <ArrowRight className="h-4 w-4 shrink-0" />
      </button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label="Write here"
            onClick={onWriteHere}
          >
            <ArrowDownToLine className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">
          Write here
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
