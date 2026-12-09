import { BoardOverlayComposer } from "./board-overlay-composer"
import { useComposeOverlay, closeCompose, notifyComposePosted } from "@/stores/compose-overlay-store"

export function ComposeOverlayMount({ workspaceId }: { workspaceId: string }) {
  const { open, defaultTarget } = useComposeOverlay()
  return (
    <BoardOverlayComposer
      workspaceId={workspaceId}
      open={open}
      defaultTarget={defaultTarget}
      onOpenChange={(next) => {
        if (!next) closeCompose()
      }}
      onPosted={notifyComposePosted}
    />
  )
}
