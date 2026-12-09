import { useRef, type MouseEvent, type PointerEvent } from "react"

export function useContextMenuHoldGuard() {
  const heldRef = useRef(false)
  return {
    onContextMenu: (event: MouseEvent) => {
      if (event.buttons === 0 || heldRef.current) return
      heldRef.current = true
      window.addEventListener("pointerup", () => (heldRef.current = false), { once: true })
    },
    onPointerUpCapture: (event: PointerEvent) => {
      if (heldRef.current) event.stopPropagation()
    },
  }
}
