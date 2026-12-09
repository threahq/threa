import { useEffect } from "react"
import { settingAnchorId } from "./settings-registry"
import { scrollWithin } from "./scroll-within"

const HIGHLIGHT_MS = 2400
const LANDING_GIVE_UP_MS = 15_000

export function prefersReducedMotion(): boolean {
  return (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    document.documentElement.classList.contains("reduced-motion")
  )
}

export function useLandOnSetting(container: HTMLElement | null, page: string | null, setting: string | null) {
  useEffect(() => {
    if (!container || !page || !setting) return
    let highlighted: HTMLElement | null = null
    let clearTimer: ReturnType<typeof setTimeout> | undefined
    const land = (): boolean => {
      const row = container.querySelector<HTMLElement>(`#${CSS.escape(settingAnchorId(setting))}`)
      if (!row) return false
      scrollWithin(container, row, "center", prefersReducedMotion() ? "auto" : "smooth")
      row.focus({ preventScroll: true })
      row.dataset.highlighted = "true"
      highlighted = row
      clearTimer = setTimeout(() => row.removeAttribute("data-highlighted"), HIGHLIGHT_MS)
      return true
    }
    if (land()) return () => clearTimeout(clearTimer)
    const observer = new MutationObserver(() => {
      if (land()) observer.disconnect()
    })
    observer.observe(container, { childList: true, subtree: true })
    const giveUp = setTimeout(() => observer.disconnect(), LANDING_GIVE_UP_MS)
    return () => {
      observer.disconnect()
      clearTimeout(giveUp)
      clearTimeout(clearTimer)
      highlighted?.removeAttribute("data-highlighted")
    }
  }, [container, page, setting])
}
