import { useEffect, useCallback, useRef } from "react"
import { usePreferences } from "@/contexts"
import {
  SHORTCUT_ACTIONS,
  matchesKeyBinding,
  getEffectiveKeyBinding,
  isSafeShortcutBinding,
} from "@/lib/keyboard-shortcuts"

type ShortcutHandlers = Partial<Record<string, (event: KeyboardEvent) => boolean | void>>

export function useKeyboardShortcuts(handlers: ShortcutHandlers, enabled = true) {
  const { preferences } = usePreferences()
  const customBindings = preferences?.keyboardShortcuts ?? {}

  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      const isInput = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable

      for (const action of SHORTCUT_ACTIONS) {
        const handler = handlersRef.current[action.id]
        if (!handler) continue

        const binding = getEffectiveKeyBinding(action.id, customBindings)
        if (!binding || !isSafeShortcutBinding(binding)) continue

        if (isInput && !action.global) continue

        if (matchesKeyBinding(event, binding)) {
          if (handler(event) === false) return
          event.preventDefault()
          return
        }
      }
    },
    [customBindings]
  )

  useEffect(() => {
    if (!enabled) return

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [enabled, handleKeyDown])
}
