import { createContext, useContext, type ReactNode } from "react"
import { getCallManager, type CallController } from "@/calls/call-manager"

const CallManagerContext = createContext<CallController | null>(null)

export function CallManagerProvider({ manager, children }: { manager: CallController; children: ReactNode }) {
  return <CallManagerContext.Provider value={manager}>{children}</CallManagerContext.Provider>
}

export function useCallManager(): CallController {
  return useContext(CallManagerContext) ?? getCallManager()
}
