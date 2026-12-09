import { Extension, isAndroid } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import { KEYBOARD_VIEWPORT_THRESHOLD_PX } from "@/hooks/use-visual-viewport"

const TAP_TO_DROP_MS = 3_000
const ARMED_MS = 15_000
const TAP_SLOP_PX = 10

export const AndroidSpellcheckKeyboard = Extension.create({
  name: "androidSpellcheckKeyboard",
  addProseMirrorPlugins() {
    if (!isAndroid()) return []
    return [new Plugin({ key: new PluginKey("androidSpellcheckKeyboard"), view: watchKeyboardDrop })]
  },
})

type Phase = { kind: "idle" } | { kind: "tapped"; at: number } | { kind: "armed"; until: number }

const IDLE: Phase = { kind: "idle" }

function watchKeyboardDrop(view: EditorView) {
  const visualViewport = window.visualViewport
  if (!visualViewport) return {}

  let lowestHeight = visualViewport.height
  let phase: Phase = IDLE
  let restoreTimer = 0

  const isArmed = () => phase.kind === "armed" && Date.now() <= phase.until

  const isSpellcheckPaused = () => view.dom.getAttribute("spellcheck") === "false"
  const pauseSpellcheck = () => view.dom.setAttribute("spellcheck", "false")
  const resumeSpellcheck = () => view.dom.removeAttribute("spellcheck")

  const onResize = () => {
    const height = visualViewport.height
    if (height < lowestHeight) {
      lowestHeight = height
      return
    }
    if (height <= lowestHeight + KEYBOARD_VIEWPORT_THRESHOLD_PX) return

    lowestHeight = height
    const tapCausedDrop = phase.kind === "tapped" && Date.now() - phase.at <= TAP_TO_DROP_MS
    if (view.hasFocus() && tapCausedDrop) phase = { kind: "armed", until: Date.now() + ARMED_MS }
  }

  const stopWatchingTaps = watchTaps(view.dom, {
    tap: () => {
      if (isArmed()) pauseSpellcheck()
      phase = { kind: "tapped", at: Date.now() }
    },
    touchElsewhere: () => {
      phase = IDLE
    },
  })
  const onKeyDown = () => {
    if (phase.kind === "armed") phase = IDLE
  }

  const onWordFinished = (event: InputEvent) => {
    if (!isSpellcheckPaused() || !movesPastWord(event)) return
    setTimeout(resumeSpellcheck, 0)
  }

  const onSuggestionApplied = (event: InputEvent) => {
    if (event.inputType !== "insertReplacementText" || !isArmed()) return
    phase = IDLE
    clearTimeout(restoreTimer)
    restoreTimer = window.setTimeout(() => {
      if (view.isDestroyed || !view.hasFocus()) return
      view.dom.blur()
      view.focus()
    }, 0)
  }

  visualViewport.addEventListener("resize", onResize)
  view.dom.addEventListener("beforeinput", onWordFinished)
  view.dom.addEventListener("beforeinput", onSuggestionApplied)
  view.dom.addEventListener("blur", resumeSpellcheck)
  document.addEventListener("keydown", onKeyDown, true)

  return {
    destroy() {
      clearTimeout(restoreTimer)
      stopWatchingTaps()
      visualViewport.removeEventListener("resize", onResize)
      view.dom.removeEventListener("beforeinput", onWordFinished)
      view.dom.removeEventListener("beforeinput", onSuggestionApplied)
      view.dom.removeEventListener("blur", resumeSpellcheck)
      document.removeEventListener("keydown", onKeyDown, true)
    },
  }
}

function watchTaps(target: HTMLElement, on: { tap: () => void; touchElsewhere: () => void }) {
  let start: { x: number; y: number } | null = null

  const onPointerDown = (event: PointerEvent) => {
    if (target.contains(event.target as Node)) {
      start = { x: event.clientX, y: event.clientY }
      return
    }
    start = null
    on.touchElsewhere()
  }
  const onPointerUp = (event: PointerEvent) => {
    if (!start || !target.contains(event.target as Node)) return
    const travel = Math.hypot(event.clientX - start.x, event.clientY - start.y)
    start = null
    if (travel <= TAP_SLOP_PX) on.tap()
  }
  const onPointerCancel = () => {
    start = null
  }

  document.addEventListener("pointerdown", onPointerDown, true)
  document.addEventListener("pointerup", onPointerUp, true)
  document.addEventListener("pointercancel", onPointerCancel, true)

  return () => {
    document.removeEventListener("pointerdown", onPointerDown, true)
    document.removeEventListener("pointerup", onPointerUp, true)
    document.removeEventListener("pointercancel", onPointerCancel, true)
  }
}

function movesPastWord(event: InputEvent): boolean {
  if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") return true
  return event.data !== null && /\s/.test(event.data)
}
