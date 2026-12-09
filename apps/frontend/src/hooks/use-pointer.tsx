import { useSyncExternalStore } from "react"
import { useIsMobile } from "./use-mobile"

export const COARSE_POINTER_QUERY = "(pointer: coarse)"

const coarseMql = typeof window !== "undefined" ? window.matchMedia(COARSE_POINTER_QUERY) : null

function subscribe(onChange: () => void) {
  coarseMql?.addEventListener("change", onChange)
  return () => coarseMql?.removeEventListener("change", onChange)
}

function getSnapshot() {
  return coarseMql?.matches ?? false
}

function getServerSnapshot() {
  return false
}

export function isCoarsePointerDevice() {
  return getSnapshot()
}

export function useCoarsePointer() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

export function useIsMobileOrCoarse() {
  const isNarrowViewport = useIsMobile()
  const isTouchPrimary = useCoarsePointer()
  return isNarrowViewport || isTouchPrimary
}
