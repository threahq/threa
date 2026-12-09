import { useEffect, useRef } from "react"

export function useInboxRowHover(onInboxHoverChange?: (hovering: boolean) => void) {
  const isHoveredRef = useRef(false)
  const onInboxHoverChangeRef = useRef(onInboxHoverChange)
  onInboxHoverChangeRef.current = onInboxHoverChange
  useEffect(() => {
    return () => {
      if (isHoveredRef.current) onInboxHoverChangeRef.current?.(false)
    }
  }, [])
  const handlePointerEnter = () => {
    isHoveredRef.current = true
    onInboxHoverChange?.(true)
  }
  const handlePointerLeave = () => {
    isHoveredRef.current = false
    onInboxHoverChange?.(false)
  }
  return { handlePointerEnter, handlePointerLeave }
}
