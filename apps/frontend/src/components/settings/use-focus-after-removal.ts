import { useCallback, useLayoutEffect, useRef } from "react"

export const FOCUS_ITEM = { "data-focus-item": "" } as const
export const FOCUS_FALLBACK = { "data-focus-fallback": "" } as const
export const FOCUS_SCOPE = { "data-focus-scope": "" } as const

interface PendingRemoval {
  element: HTMLElement
  scope: HTMLElement
  index: number
}

export function useFocusAfterRemoval(): (removed: HTMLElement) => void {
  const pending = useRef<PendingRemoval | null>(null)

  useLayoutEffect(() => {
    const removal = pending.current
    if (!removal || removal.element.isConnected) return
    pending.current = null
    const active = document.activeElement
    if (active && active !== document.body) return
    const items = [...removal.scope.querySelectorAll<HTMLElement>("[data-focus-item]")]
    const target =
      items[removal.index] ??
      items[removal.index - 1] ??
      removal.scope.querySelector<HTMLElement>("[data-focus-fallback]")
    target?.focus()
  })

  return useCallback((removed: HTMLElement) => {
    const scope = removed.closest<HTMLElement>("[data-focus-scope]")
    if (!scope) return
    const items = [...scope.querySelectorAll<HTMLElement>("[data-focus-item]")]
    pending.current = { element: removed, scope, index: items.indexOf(removed) }
  }, [])
}
