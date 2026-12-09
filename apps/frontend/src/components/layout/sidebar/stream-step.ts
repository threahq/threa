import { useNavigate } from "react-router-dom"
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts"
import { useStreamPick } from "./stream-pick"

export function stepSidebarStream(order: string[], activeStreamId: string | undefined, direction: 1 | -1) {
  const index = activeStreamId ? order.indexOf(activeStreamId) : -1
  if (index === -1) return (direction === 1 ? order[0] : order[order.length - 1]) ?? null
  return order[index + direction] ?? null
}

interface SidebarStreamStepShortcutsProps {
  workspaceId: string
  order: string[]
  activeStreamId: string | undefined
}

export function SidebarStreamStepShortcuts({ workspaceId, order, activeStreamId }: SidebarStreamStepShortcutsProps) {
  const navigate = useNavigate()
  const pick = useStreamPick()
  const step = (direction: 1 | -1) => {
    const target = stepSidebarStream(order, activeStreamId, direction)
    if (target && !pick(target)) navigate(`/w/${workspaceId}/s/${target}`)
  }

  useKeyboardShortcuts({
    sidebarNextStream: () => step(1),
    sidebarPreviousStream: () => step(-1),
  })

  return null
}
