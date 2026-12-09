import { useLayoutEffect } from "react"
import { PANE_TRANSITION_MS } from "@/components/panes"

export function usePanelInset(insetRight: number, insetAnimates: boolean) {
  useLayoutEffect(() => {
    const root = document.documentElement
    root.style.setProperty("--panel-inset-right", `${insetRight}px`)
    root.style.setProperty("--panel-inset-duration", insetAnimates ? `${PANE_TRANSITION_MS}ms` : "0ms")
  }, [insetRight, insetAnimates])

  useLayoutEffect(
    () => () => {
      const root = document.documentElement
      root.style.setProperty("--panel-inset-right", "0px")
      root.style.setProperty("--panel-inset-duration", "0ms")
    },
    []
  )
}
