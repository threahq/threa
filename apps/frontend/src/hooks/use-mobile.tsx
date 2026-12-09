import { useSyncExternalStore } from "react"

export const MOBILE_BREAKPOINT = 640

export const MOBILE_VIEWPORT_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

const mql = typeof window !== "undefined" ? window.matchMedia(MOBILE_VIEWPORT_QUERY) : null

function subscribe(onChange: () => void) {
  mql?.addEventListener("change", onChange)
  return () => mql?.removeEventListener("change", onChange)
}

function getSnapshot() {
  return mql?.matches ?? false
}

export function isMobileViewport() {
  return getSnapshot()
}

export function useIsMobile() {
  return useSyncExternalStore(subscribe, getSnapshot)
}

export const SPLIT_VIEW_BREAKPOINT = 1024

const splitCapableQuery = `(min-width: ${SPLIT_VIEW_BREAKPOINT}px)`
const splitMql = typeof window !== "undefined" ? window.matchMedia(splitCapableQuery) : null

function subscribeSplit(onChange: () => void) {
  splitMql?.addEventListener("change", onChange)
  return () => splitMql?.removeEventListener("change", onChange)
}

function getSplitSnapshot() {
  return splitMql?.matches ?? false
}

export function useIsSplitCapable() {
  return useSyncExternalStore(subscribeSplit, getSplitSnapshot)
}
