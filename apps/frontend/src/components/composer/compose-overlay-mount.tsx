import { NewMessageOverlay } from "./new-message-composer"
import { useComposeOverlay, closeCompose, notifyComposePosted } from "@/stores/compose-overlay-store"

export function ComposeOverlayMount({ workspaceId }: { workspaceId: string }) {
  const { open } = useComposeOverlay()
  return (
    <NewMessageOverlay
      workspaceId={workspaceId}
      open={open}
      onOpenChange={(next) => {
        if (!next) closeCompose()
      }}
      onPosted={notifyComposePosted}
    />
  )
}
