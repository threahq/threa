import { createContext, useContext, useEffect, type MutableRefObject } from "react"
import type { SendVerb } from "@/lib/reference-audience"
import type { ComposerSubmitOptions } from "./message-composer"

export interface StashedDraftsComposerBridge {
  openRef: MutableRefObject<(() => void) | null>
  openScheduledRef: MutableRefObject<(() => void) | null>
  reportScheduledCount: (count: number) => void
  focusComposer: () => void
  askBeforeSend: (send: (options?: ComposerSubmitOptions) => void, verb: SendVerb) => void
}

export const StashedDraftsComposerBridgeContext = createContext<StashedDraftsComposerBridge | null>(null)

export function useStashedDraftsBridge(): StashedDraftsComposerBridge | null {
  return useContext(StashedDraftsComposerBridgeContext)
}

export function useRegisterStashedDraftsOpen(open: () => void) {
  const bridge = useStashedDraftsBridge()
  useEffect(() => {
    if (!bridge) return
    bridge.openRef.current = open
    return () => {
      if (bridge.openRef.current === open) bridge.openRef.current = null
    }
  }, [bridge, open])
}

export function useReportScheduledCount(count: number) {
  const bridge = useStashedDraftsBridge()
  useEffect(() => {
    if (!bridge) return
    bridge.reportScheduledCount(count)
    return () => bridge.reportScheduledCount(0)
  }, [bridge, count])
}

export function useRegisterScheduledMessagesOpen(open: () => void) {
  const bridge = useStashedDraftsBridge()
  useEffect(() => {
    if (!bridge) return
    bridge.openScheduledRef.current = open
    return () => {
      if (bridge.openScheduledRef.current === open) bridge.openScheduledRef.current = null
    }
  }, [bridge, open])
}
