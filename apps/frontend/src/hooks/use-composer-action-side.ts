import { usePreferencesOptional } from "@/contexts"
import { DEFAULT_ACCESSIBILITY, type ComposerActionSide } from "@threahq/types"

export function useComposerActionSide(): ComposerActionSide {
  return (
    usePreferencesOptional()?.preferences?.accessibility?.composerActionSide ?? DEFAULT_ACCESSIBILITY.composerActionSide
  )
}

export function composerPopoverAlign(side: ComposerActionSide): "start" | "end" {
  return side === "left" ? "start" : "end"
}
