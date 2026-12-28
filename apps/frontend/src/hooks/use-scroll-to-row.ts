import { useLayoutEffect, useRef, type RefObject } from "react"
import type { VirtualizerHandle } from "virtua"
import { useStableCallback } from "./use-stable-callback"

export function useScrollToRow(
  listRef: RefObject<VirtualizerHandle | null>,
  rowKeys: readonly string[]
): (index: number) => void {
  const aimRef = useRef<{ key: string; index: number; frame: number } | null>(null)

  const scrollToRow = useStableCallback((index: number) => {
    if (aimRef.current) cancelAnimationFrame(aimRef.current.frame)
    const frame = requestAnimationFrame(() => {
      aimRef.current = null
    })
    aimRef.current = { key: rowKeys[index], index, frame }
    try {
      listRef.current?.scrollToIndex(index, { align: "center" })
    } catch {}
  })

  useLayoutEffect(() => {
    const aim = aimRef.current
    if (!aim) return
    const index = rowKeys.indexOf(aim.key)
    if (index >= 0 && index !== aim.index) scrollToRow(index)
  }, [rowKeys, scrollToRow])

  return scrollToRow
}
