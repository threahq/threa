import { useNewMessage } from "@/components/composer/use-new-message"
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts"

export function NewMessageKeyboardHandler({ workspaceId }: { workspaceId: string }) {
  const { openHere } = useNewMessage(workspaceId)
  useKeyboardShortcuts({ newMessage: openHere })
  return null
}
