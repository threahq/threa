import { useSyncExternalStore } from "react"

const anyCoarseQuery = "(any-pointer: coarse)"

const anyCoarseMql =
  typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(anyCoarseQuery) : null

function hasMaxTouchPoints(): boolean {
  return typeof navigator !== "undefined" && navigator.maxTouchPoints > 0
}

function subscribe(onChange: () => void) {
  anyCoarseMql?.addEventListener("change", onChange)
  return () => anyCoarseMql?.removeEventListener("change", onChange)
}

function getSnapshot(): boolean {
  return (anyCoarseMql?.matches ?? false) || hasMaxTouchPoints()
}

function getServerSnapshot(): boolean {
  return false
}

export function useTouchCapable(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
