import {
  createComposePanelId,
  isConversationPanel,
  isDraftPanel,
  useCurrentPane,
  usePanel,
  usePaneFocusLanding,
} from "@/contexts"
import { useComposePaneOpen } from "@/components/composer/compose-pane"
import { useNewMessage } from "@/components/composer/new-message-composer"
import { landFocus } from "@/components/layout/pane-shortcuts"
import { streamOfPane } from "@/components/layout/sidebar/stream-pick"
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts"
import { isPostableStream } from "@/lib/board-post-target"
import { NEW_MESSAGE_DRAFT_KEY } from "@/lib/board/draft-keys"
import { useComposeOverlay } from "@/stores/compose-overlay-store"
import { useWorkspaceStreams } from "@/stores/workspace-store"

const NEW_MESSAGE_PANE_ID = createComposePanelId(NEW_MESSAGE_DRAFT_KEY)

function streamHere(panelId: string | null, mainStreamId: string | undefined): string | undefined {
  if (panelId && !isConversationPanel(panelId) && !isDraftPanel(panelId)) {
    const paneStreamId = streamOfPane(panelId)
    if (paneStreamId) return paneStreamId
  }
  return mainStreamId
}

export function NewMessageKeyboardHandler({
  workspaceId,
  mainStreamId,
}: {
  workspaceId: string
  mainStreamId: string | undefined
}) {
  const panelId = useCurrentPane()
  const { setCurrentPane } = usePanel()
  const paneLanding = usePaneFocusLanding()
  const paneOpen = useComposePaneOpen(NEW_MESSAGE_DRAFT_KEY)
  const sheetOpen = useComposeOverlay().open
  const streams = useWorkspaceStreams(workspaceId)
  const newMessage = useNewMessage(workspaceId)

  useKeyboardShortcuts({
    newMessage: () => {
      if (sheetOpen) {
        newMessage.open({ focus: true })
        return
      }
      if (paneOpen) {
        setCurrentPane(NEW_MESSAGE_PANE_ID)
        landFocus(paneLanding, NEW_MESSAGE_PANE_ID)
        return
      }
      const hereId = streamHere(panelId, mainStreamId)
      const here = streams.find((stream) => stream.id === hereId)
      newMessage.open({ target: here && isPostableStream(here) ? here.id : undefined, type: "message", focus: true })
      if (newMessage.href) landFocus(paneLanding, NEW_MESSAGE_PANE_ID)
    },
  })

  return null
}
