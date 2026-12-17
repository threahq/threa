import { useMatch, useNavigate } from "react-router-dom"
import { isConversationPanel, isDraftPanel, useCurrentPane, usePaneFocusLanding, usePanel } from "@/contexts"
import { usePaneLinks } from "@/components/composer/compose-pane"
import { landFocus } from "@/components/layout/pane-shortcuts"
import { streamOfPane } from "@/components/layout/sidebar/stream-pick"
import { useBoardDraftsReady, useScopeDraftPreview } from "@/hooks/use-scope-draft-preview"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { isPostableStream } from "@/lib/board-post-target"
import { writeDraftTarget, writeDraftType, type NewMessageType } from "@/lib/board-target-store"
import { NEW_MESSAGE_DRAFT_KEY } from "@/lib/board/draft-keys"
import { activatePanelTab, panelIdsOf } from "@/lib/panel-tabs"

export const NEW_MESSAGE_PANE = "page:new"

export interface NewMessageOpenOptions {
  target?: string
  type?: NewMessageType
}

export function streamHere(panelId: string | null, mainStreamId: string | undefined): string | undefined {
  if (panelId && !isConversationPanel(panelId) && !isDraftPanel(panelId)) {
    const paneStreamId = streamOfPane(panelId)
    if (paneStreamId) return paneStreamId
  }
  return mainStreamId
}

export function useNewMessage(workspaceId: string): {
  href: string
  prefill: (options: NewMessageOpenOptions) => void
  openHere: () => void
} {
  const path = `/w/${workspaceId}/new`
  const navigate = useNavigate()
  const { layout, setCurrentPane, getNavigateUrl, getTabUrl } = usePanel()
  const paneLanding = usePaneFocusLanding()
  const currentPane = useCurrentPane()
  const mainStreamId = useMatch("/w/:workspaceId/s/:streamId")?.params.streamId
  const streams = useWorkspaceStreams(workspaceId)
  const { sideHref } = usePaneLinks(NEW_MESSAGE_PANE, !useIsMobileOrCoarse())
  const draftsReady = useBoardDraftsReady(workspaceId)
  const hasDraft = useScopeDraftPreview(workspaceId, NEW_MESSAGE_DRAFT_KEY) !== null
  const draftIsKnownEmpty = draftsReady && !hasDraft

  const prefill = useStableCallback((options: NewMessageOpenOptions) => {
    if (!draftIsKnownEmpty) return
    if (options.target !== undefined) writeDraftTarget(workspaceId, options.target)
    if (options.type !== undefined) writeDraftType(workspaceId, options.type)
  })
  const openHere = useStableCallback(() => {
    if (!panelIdsOf(layout).includes(NEW_MESSAGE_PANE)) {
      const here = streams.find((stream) => stream.id === streamHere(currentPane, mainStreamId))
      prefill({ target: here && isPostableStream(here) ? here.id : undefined, type: "message" })
      navigate(getNavigateUrl(NEW_MESSAGE_PANE))
    } else {
      if (activatePanelTab(layout, NEW_MESSAGE_PANE) !== layout) {
        navigate(getTabUrl(NEW_MESSAGE_PANE), { replace: true })
      }
      setCurrentPane(NEW_MESSAGE_PANE)
    }
    landFocus(paneLanding, NEW_MESSAGE_PANE)
  })
  return { href: sideHref ?? path, prefill, openHere }
}
