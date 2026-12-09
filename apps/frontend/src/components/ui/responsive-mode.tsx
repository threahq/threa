import * as React from "react"
import { useIsMobile } from "@/hooks/use-mobile"

const ResponsiveModeContext = React.createContext<boolean | null>(null)

export function ResponsiveModeProvider({ isMobile, children }: { isMobile: boolean; children: React.ReactNode }) {
  return <ResponsiveModeContext.Provider value={isMobile}>{children}</ResponsiveModeContext.Provider>
}

export function useResponsiveMode(): boolean {
  const fromRoot = React.useContext(ResponsiveModeContext)
  const live = useIsMobile()
  return fromRoot ?? live
}
