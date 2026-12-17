import { useRef } from "react"
import { DEFAULT_USER_PREFERENCES, type BlockExitMode } from "@threahq/types"
import { usePreferences } from "@/contexts"

export function useBlockExitModeRef(): { current: BlockExitMode } {
  const { preferences } = usePreferences()
  const ref = useRef<BlockExitMode>(DEFAULT_USER_PREFERENCES.blockExitMode)
  ref.current = preferences?.blockExitMode ?? DEFAULT_USER_PREFERENCES.blockExitMode
  return ref
}
