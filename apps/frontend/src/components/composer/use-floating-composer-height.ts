import { useLayoutEffect, useRef, type RefObject } from "react"
import { FLOATING_COMPOSER_HEIGHT_VAR } from "./floating-composer-anchor"

interface UseFloatingComposerHeightOptions {
  anchorEl: HTMLElement | null | undefined
  ownerId: string
  active: boolean
  onHeightChange?: (px: number, opts: { initial: boolean }) => void
}

export function useFloatingComposerHeight({
  anchorEl,
  ownerId,
  active,
  onHeightChange,
}: UseFloatingComposerHeightOptions): RefObject<HTMLDivElement | null> {
  const shellRef = useRef<HTMLDivElement>(null)
  const onHeightChangeRef = useRef(onHeightChange)
  onHeightChangeRef.current = onHeightChange
  const hasPublished = useRef(false)

  useLayoutEffect(() => {
    if (!active || !anchorEl) return
    const shell = shellRef.current
    if (!shell) return

    let lastPublished: number | null = null
    let isInitialMeasure = true

    const write = () => {
      const px = Math.ceil(shell.getBoundingClientRect().height)
      if (px <= 0 && lastPublished !== null) return
      anchorEl.style.setProperty(FLOATING_COMPOSER_HEIGHT_VAR, `${px}px`)
      anchorEl.dataset.floatingComposerOwner = ownerId
      if (isInitialMeasure || px !== lastPublished) {
        onHeightChangeRef.current?.(px, { initial: isInitialMeasure && !hasPublished.current })
      }
      lastPublished = px
      isInitialMeasure = false
      hasPublished.current = true
    }

    write()
    const ro = new ResizeObserver(write)
    ro.observe(shell)
    return () => {
      ro.disconnect()
      if (anchorEl.dataset.floatingComposerOwner === ownerId) {
        anchorEl.style.removeProperty(FLOATING_COMPOSER_HEIGHT_VAR)
        delete anchorEl.dataset.floatingComposerOwner
      }
    }
  }, [active, anchorEl, ownerId])

  return shellRef
}
