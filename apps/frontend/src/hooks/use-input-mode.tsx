import { useSyncExternalStore } from "react"

export type InputMode = "mouse" | "touch"

const INPUT_ATTR = "data-input"

function initialMode(): InputMode {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "mouse"
  return window.matchMedia("(pointer: coarse)").matches ? "touch" : "mouse"
}

let mode: InputMode = initialMode()
const listeners = new Set<() => void>()

function applyAttribute() {
  if (typeof document !== "undefined") document.documentElement.setAttribute(INPUT_ATTR, mode)
}

function setMode(next: InputMode) {
  if (next === mode) return
  mode = next
  applyAttribute()
  for (const l of listeners) l()
}

function handlePointer(event: PointerEvent) {
  if (event.pointerType === "touch") setMode("touch")
  else if (event.pointerType === "mouse" || event.pointerType === "pen") setMode("mouse")
}

if (typeof window !== "undefined") {
  applyAttribute()
  window.addEventListener("pointerdown", handlePointer, { capture: true, passive: true })
  window.addEventListener("pointermove", handlePointer, { capture: true, passive: true })
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

function getSnapshot(): InputMode {
  return mode
}

function getServerSnapshot(): InputMode {
  return "mouse"
}

export function useInputMode(): InputMode {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
