import { useCallback, useLayoutEffect, useState, type RefObject } from "react"

export interface MeasuredLines {
  lineCount: number | null
  lineHeightPx: number | null
  heightPx?: number | null
}

const UNMEASURED: MeasuredLines = { lineCount: null, lineHeightPx: null, heightPx: null }

function resolveLineHeightPx(el: HTMLElement): number {
  const cs = getComputedStyle(el)
  const lh = Number.parseFloat(cs.lineHeight)
  if (Number.isFinite(lh) && lh > 0) return lh
  const fs = Number.parseFloat(cs.fontSize)
  return Number.isFinite(fs) && fs > 0 ? fs * 1.2 : 0
}

export function useMeasuredLineCount(
  ref: RefObject<HTMLElement | null>,
  deps: ReadonlyArray<unknown>,
  { measureLines = true }: { measureLines?: boolean } = {}
): MeasuredLines & { remeasure: () => void } {
  const [measured, setMeasured] = useState<MeasuredLines>(UNMEASURED)

  const remeasure = useCallback(() => {
    const node = ref.current
    if (!node) return
    const height = node.scrollHeight
    const lineHeightPx = measureLines ? resolveLineHeightPx(node) : null
    if (height <= 0 || (lineHeightPx !== null && lineHeightPx <= 0)) {
      return
    }
    const lineCount = lineHeightPx === null ? null : height / lineHeightPx
    setMeasured((prev) =>
      prev.lineHeightPx === lineHeightPx && prev.heightPx === height
        ? prev
        : { lineCount, lineHeightPx, heightPx: height }
    )
  }, [ref, measureLines])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return

    remeasure()

    const observer = new ResizeObserver(remeasure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, remeasure, ...deps])

  return { ...measured, remeasure }
}
