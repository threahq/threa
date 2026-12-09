import { useEffect, useRef } from "react"
import { MOBILE_VIEWPORT_QUERY } from "./use-mobile"
import { COARSE_POINTER_QUERY } from "./use-pointer"

export function focusAtEnd(el: HTMLElement) {
  el.focus()
  const sel = window.getSelection()
  if (!sel) return

  let node: Node = el
  while (node.lastChild) {
    node = node.lastChild
  }
  const offset = node.nodeType === Node.TEXT_NODE ? (node.textContent?.length ?? 0) : 0
  sel.collapse(node, offset)
}

function isOnScreen(element: HTMLElement): boolean {
  if (element.getClientRects().length === 0 || element.closest("[inert]")) return false
  const rect = element.getBoundingClientRect()
  return rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth
}

export function findVisibleZoneEditor(zone: HTMLElement | null): HTMLElement | null {
  if (!zone) return null
  return Array.from(zone.querySelectorAll<HTMLElement>('[contenteditable="true"]'))
    .filter((element) => !element.closest("[data-inline-edit]"))
    .reduceRight<HTMLElement | null>((match, element) => {
      if (match) return match
      return isOnScreen(element) ? element : null
    }, null)
}

function findScopeEditor(scope: HTMLElement): HTMLElement | null {
  return findVisibleZoneEditor(scope)
}

const OPENER_POLL_FRAMES = 20

function isMobileOrCoarse(): boolean {
  return window.matchMedia(MOBILE_VIEWPORT_QUERY).matches || window.matchMedia(COARSE_POINTER_QUERY).matches
}

type PendingOpen = { scope: HTMLElement | null; chars: string }

export function zoneContainer(zone: "main" | "panel", clicked: HTMLElement | null): HTMLElement | null {
  if (clicked?.isConnected && clicked.dataset.editorZone === zone && !clicked.closest("[inert]")) return clicked
  return (
    Array.from(document.querySelectorAll<HTMLElement>(`[data-editor-zone="${zone}"]`)).find(
      (element) => !element.closest("[inert]")
    ) ?? null
  )
}

export function useTypeToFocus() {
  const lastZoneRef = useRef<"main" | "panel">("main")
  const lastZoneElRef = useRef<HTMLElement | null>(null)
  const lastScopeRef = useRef<HTMLElement | null>(null)
  const pendingOpenRef = useRef<PendingOpen | null>(null)

  useEffect(() => {
    function openAndCapture(scope: HTMLElement, opener: HTMLElement, char: string) {
      opener.click()
      const pending: PendingOpen = { scope, chars: char }
      pendingOpenRef.current = pending
      let framesLeft = OPENER_POLL_FRAMES
      const poll = () => {
        if (pendingOpenRef.current !== pending) return
        const editor = findScopeEditor(scope)
        if (editor) {
          pendingOpenRef.current = null
          focusAtEnd(editor)
          document.execCommand("insertText", false, pending.chars)
          return
        }
        framesLeft -= 1
        if (framesLeft > 0) {
          requestAnimationFrame(poll)
          return
        }
        pendingOpenRef.current = null
      }
      requestAnimationFrame(poll)
    }

    function holdForLanding(char: string) {
      const landing = Array.from(document.querySelectorAll<HTMLElement>("[data-pane-gliding]")).filter(
        (pane) => !pane.querySelector('[contenteditable="true"]')
      )
      const pending: PendingOpen = { scope: null, chars: char }
      pendingOpenRef.current = pending
      let framesLeft = OPENER_POLL_FRAMES
      const poll = () => {
        if (pendingOpenRef.current !== pending) return
        const gliding = document.querySelector("[data-pane-gliding]") !== null
        const landed = gliding ? null : (activeEditor() ?? landing.map(findVisibleZoneEditor).find(Boolean) ?? null)
        const editor = landed ?? (!gliding && (landing.length === 0 || --framesLeft <= 0) ? zoneEditor() : null)
        if (editor) {
          pendingOpenRef.current = null
          focusAtEnd(editor)
          document.execCommand("insertText", false, pending.chars)
          return
        }
        if (gliding || framesLeft > 0) {
          requestAnimationFrame(poll)
          return
        }
        pendingOpenRef.current = null
      }
      requestAnimationFrame(poll)
    }

    function activeEditor(): HTMLElement | null {
      const active = document.activeElement
      return active instanceof HTMLElement && active.isContentEditable ? active : null
    }

    function zoneEditor(): HTMLElement | null {
      const panelPresent = zoneContainer("panel", lastZoneElRef.current) !== null
      if (lastZoneRef.current === "panel" && panelPresent) {
        return findVisibleZoneEditor(zoneContainer("panel", lastZoneElRef.current))
      }
      const other = lastZoneRef.current === "main" ? "panel" : "main"
      return (
        findVisibleZoneEditor(zoneContainer(lastZoneRef.current, lastZoneElRef.current)) ??
        findVisibleZoneEditor(zoneContainer(other, lastZoneElRef.current))
      )
    }

    function handleClick(e: MouseEvent) {
      const target = e.target as HTMLElement | null
      pendingOpenRef.current = null
      lastScopeRef.current = target?.closest<HTMLElement>("[data-type-capture-scope]") ?? null
      const zone = target?.closest<HTMLElement>("[data-editor-zone]")
      if (zone) {
        const value = zone.dataset.editorZone
        if (value === "main" || value === "panel") {
          lastZoneRef.current = value
          lastZoneElRef.current = zone
        }
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.isComposing || e.defaultPrevented) return

      const active = document.activeElement
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return
      }

      const pending = pendingOpenRef.current
      if (pending && (pending.scope === null || lastScopeRef.current === pending.scope)) {
        e.preventDefault()
        pending.chars += e.key
        return
      }

      const openDialog = document.querySelector<HTMLElement>('[role="dialog"][data-state="open"]')
      if (openDialog) {
        const dialogEditor = openDialog.querySelector<HTMLElement>('[contenteditable="true"]')
        if (dialogEditor) {
          focusAtEnd(dialogEditor)
        }
        return
      }

      const inlineEditor = Array.from(
        document.querySelectorAll<HTMLElement>("[data-inline-edit] [contenteditable='true']")
      ).find((editor) => !editor.closest("[inert]"))
      if (inlineEditor) {
        focusAtEnd(inlineEditor)
        return
      }

      if (document.querySelector("[data-pane-gliding]")) {
        e.preventDefault()
        holdForLanding(e.key)
        return
      }

      const scope = lastScopeRef.current
      if (lastZoneRef.current === "main" && scope?.isConnected) {
        const scopedEditor = findScopeEditor(scope)
        if (scopedEditor) {
          focusAtEnd(scopedEditor)
          return
        }
        const panelEditor = findVisibleZoneEditor(zoneContainer("panel", lastZoneElRef.current))
        if (panelEditor) {
          focusAtEnd(panelEditor)
          return
        }
        const opener = scope.querySelector<HTMLElement>("[data-composer-opener]")
        if (opener && isOnScreen(opener)) {
          if (isMobileOrCoarse()) {
            opener.click()
          } else {
            e.preventDefault()
            openAndCapture(scope, opener, e.key)
          }
        }
        return
      }

      const editor = zoneEditor()
      if (editor) focusAtEnd(editor)
    }

    document.addEventListener("click", handleClick, true)
    document.addEventListener("keydown", handleKeyDown)

    return () => {
      document.removeEventListener("click", handleClick, true)
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [])
}
