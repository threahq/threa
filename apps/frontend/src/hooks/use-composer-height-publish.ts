import { useCallback, useLayoutEffect, useRef, useState } from "react"
import {
  persistComposerHeight,
  publishComposerHeightToRoot,
  unpublishComposerHeightFromRoot,
} from "@/lib/composer-height-storage"

interface UseComposerHeightPublishOptions {
  active?: boolean
  onHeightChange?: (px: number, opts: { initial: boolean }) => void
}

export function useComposerHeightPublish({
  active = true,
  onHeightChange,
}: UseComposerHeightPublishOptions = {}): React.RefCallback<HTMLElement> {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const ref = useCallback((node: HTMLElement | null) => setEl(node), [])

  const onHeightChangeRef = useRef(onHeightChange)
  onHeightChangeRef.current = onHeightChange

  useLayoutEffect(() => {
    if (!el || !active) return

    const zone = el.closest<HTMLElement>("[data-editor-zone]")
    if (!zone) return
    let retryRafId = 0

    const rendered = Number.parseFloat(getComputedStyle(zone).getPropertyValue("--composer-height"))
    let lastPublished: number | null = Number.isFinite(rendered) ? Math.ceil(rendered) : null
    let isInitialMeasure = true

    const write = (h: number) => {
      const px = Math.ceil(h)
      if (px <= 0) {
        cancelAnimationFrame(retryRafId)
        retryRafId = requestAnimationFrame(() => {
          const measured = Math.ceil(el.getBoundingClientRect().height)
          if (measured > 0) write(measured)
        })
        return
      }
      zone.style.setProperty("--composer-height", `${px}px`)
      publishComposerHeightToRoot(el, px)
      persistComposerHeight(px)
      if (lastPublished !== null && px !== lastPublished) {
        onHeightChangeRef.current?.(px, { initial: isInitialMeasure })
      }
      lastPublished = px
      isInitialMeasure = false
    }

    write(el.getBoundingClientRect().height)

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0]
      const h = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect.height ?? el.getBoundingClientRect().height
      write(h)
    })
    ro.observe(el)

    return () => {
      cancelAnimationFrame(retryRafId)
      ro.disconnect()
      unpublishComposerHeightFromRoot(el)
    }
  }, [el, active])

  return ref
}
