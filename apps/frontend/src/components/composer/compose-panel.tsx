import { useContext, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { SidePanel, SidePanelTitle, SidePanelContent } from "@/components/ui/side-panel"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { PaneFocusContext, PaneHeader, PanelTabTitle, useProvideComposeSlot } from "@/components/panes"
import { createComposePanelId, createConversationPanelId, usePanel, useRevealReady } from "@/contexts"
import { NEW_MESSAGE_DRAFT_KEY, parseBoardDraftKey } from "@/lib/board/draft-keys"
import { NEW_MESSAGE_PANE } from "@/components/composer/use-new-message"
import { panelIdsOf } from "@/lib/panel-tabs"
import { cn } from "@/lib/utils"

interface ComposePanelProps {
  workspaceId: string
  draftKey: string
  className?: string
}

function draftHome(draftKey: string): { title: string; label: string; panelId: string } {
  if (draftKey === NEW_MESSAGE_DRAFT_KEY) {
    return { title: "This draft's New message isn't open", label: "Open New message", panelId: NEW_MESSAGE_PANE }
  }
  const board = parseBoardDraftKey(draftKey)
  if (board?.kind === "reply") {
    return {
      title: "This draft's conversation isn't open",
      label: "Open conversation",
      panelId: createConversationPanelId(board.conversationId),
    }
  }
  if (board) return { title: "This draft's board card isn't open", label: "Open board", panelId: "page:board" }
  return { title: "This draft's stream isn't open", label: "Open stream", panelId: draftKey }
}

export function ComposePanel({ workspaceId, draftKey, className }: ComposePanelProps) {
  const { getPanelUrl, layout, closeTab } = usePanel()
  const paneFocus = useContext(PaneFocusContext)
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const slot = useMemo(() => (node ? { node, paneFocus } : null), [node, paneFocus])
  const composing = useProvideComposeSlot(draftKey, slot)
  useRevealReady(true)
  const home = draftHome(draftKey)
  const homeOpen = parseBoardDraftKey(draftKey) !== null && panelIdsOf(layout).includes(home.panelId)

  return (
    <SidePanel className={className} data-editor-zone="panel">
      <PaneHeader
        workspaceId={workspaceId}
        name="Draft"
        title={
          <SidePanelTitle>
            <PanelTabTitle workspaceId={workspaceId} panelId={createComposePanelId(draftKey)} />
          </SidePanelTitle>
        }
      />
      <SidePanelContent className="relative flex flex-col">
        <div ref={setNode} className={cn("flex min-h-0 flex-1 flex-col", !composing && "hidden")} />
        {!composing && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{homeOpen ? "This draft's card isn't on screen" : home.title}</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              {homeOpen ? (
                <Button variant="outline" size="sm" onClick={() => closeTab(createComposePanelId(draftKey))}>
                  Write on its card
                </Button>
              ) : (
                <Button variant="outline" size="sm" asChild>
                  <Link to={getPanelUrl(home.panelId)}>{home.label}</Link>
                </Button>
              )}
            </EmptyContent>
          </Empty>
        )}
      </SidePanelContent>
    </SidePanel>
  )
}
