import { createContext } from "react"
import { useIsSplitCapable } from "@/hooks/use-mobile"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"

export function useAsideIsSheet(): boolean {
  const coarse = useIsMobileOrCoarse()
  const splitCapable = useIsSplitCapable()
  return coarse || !splitCapable
}

export const AsideCoversPanesContext = createContext(false)
