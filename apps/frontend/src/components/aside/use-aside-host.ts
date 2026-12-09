import { useEffect, useRef } from "react"
import { useLocation } from "react-router-dom"
import { parseAsidePanel } from "@/contexts"
import { asideHostKey, dropAsideForHost, dropAsideForHostStream } from "@/stores/aside-store"

const NO_PANES: readonly string[] = []

export function useAsideHost(panes: readonly string[] = NO_PANES): string {
  const hostKey = asideHostKey(useLocation().pathname)
  useEffect(() => () => dropAsideForHost(hostKey), [hostKey])
  const shown = useRef(panes)
  useEffect(() => {
    for (const pane of shown.current) {
      if (!panes.includes(pane)) dropAsideForHostStream(hostKey, parseAsidePanel(pane) ?? pane)
    }
    shown.current = panes
  }, [hostKey, panes])
  return hostKey
}
