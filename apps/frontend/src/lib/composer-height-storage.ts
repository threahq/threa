import { MOBILE_BREAKPOINT } from "@/hooks/use-mobile"

const CSS_VAR = "--composer-height"

const STORAGE_KEY_DESKTOP = "threa:composer-height:desktop"
const STORAGE_KEY_MOBILE = "threa:composer-height:mobile"

const DEFAULT_HEIGHT_MOBILE_PX = 80
const DEFAULT_HEIGHT_DESKTOP_PX = 144

const MIN_HEIGHT_DESKTOP_PX = 120

const MIN_HEIGHT_PX = 40
const MAX_HEIGHT_PX = 400

function isDesktopViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  return window.matchMedia(`(min-width: ${MOBILE_BREAKPOINT}px)`).matches
}

function storageKey(isDesktop: boolean): string {
  return isDesktop ? STORAGE_KEY_DESKTOP : STORAGE_KEY_MOBILE
}

function readPersisted(key: string): number | null {
  if (typeof localStorage === "undefined") return null
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed)) return null
    if (parsed < MIN_HEIGHT_PX || parsed > MAX_HEIGHT_PX) return null
    return parsed
  } catch {
    return null
  }
}

export function applyPersistedComposerHeight(): void {
  if (typeof document === "undefined") return
  const isDesktop = isDesktopViewport()
  const persisted = readPersisted(storageKey(isDesktop))
  const applied = isDesktop
    ? Math.max(persisted ?? DEFAULT_HEIGHT_DESKTOP_PX, MIN_HEIGHT_DESKTOP_PX)
    : (persisted ?? DEFAULT_HEIGHT_MOBILE_PX)
  document.documentElement.style.setProperty(CSS_VAR, `${applied}px`)
}

const rootPublishers = new Map<HTMLElement, number>()

export function publishComposerHeightToRoot(el: HTMLElement, heightPx: number): void {
  if (typeof document === "undefined") return
  rootPublishers.delete(el)
  rootPublishers.set(el, heightPx)
  document.documentElement.style.setProperty(CSS_VAR, `${heightPx}px`)
}

export function unpublishComposerHeightFromRoot(el: HTMLElement): void {
  if (typeof document === "undefined") return
  if (!rootPublishers.delete(el)) return
  let survivor: number | null = null
  for (const px of rootPublishers.values()) survivor = px
  if (survivor === null) return
  document.documentElement.style.setProperty(CSS_VAR, `${survivor}px`)
}

const STORAGE_KEY_DRAG_HEIGHT = "threa:composer-drag-height"

export const MOBILE_COMPOSER_DRAG_MIN_PX = 104
const MIN_DRAG_SANITY_CEILING_PX = 1200

function mobileDragSanityCeiling(): number {
  if (typeof window === "undefined") return MIN_DRAG_SANITY_CEILING_PX
  return Math.max(
    MIN_DRAG_SANITY_CEILING_PX,
    window.innerWidth,
    window.innerHeight,
    window.screen?.width ?? 0,
    window.screen?.height ?? 0,
    window.visualViewport?.width ?? 0,
    window.visualViewport?.height ?? 0
  )
}

export function loadMobileComposerDragHeight(): number | null {
  if (typeof localStorage === "undefined") return null
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DRAG_HEIGHT)
    if (!raw) return null
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed)) return null
    if (parsed < MOBILE_COMPOSER_DRAG_MIN_PX || parsed > mobileDragSanityCeiling()) return null
    return parsed
  } catch {
    return null
  }
}

export function persistMobileComposerDragHeight(heightPx: number): void {
  if (typeof localStorage === "undefined") return
  const rounded = Math.round(heightPx)
  if (rounded < MOBILE_COMPOSER_DRAG_MIN_PX || rounded > mobileDragSanityCeiling()) return
  try {
    localStorage.setItem(STORAGE_KEY_DRAG_HEIGHT, String(rounded))
  } catch {}
}

export function clearMobileComposerDragHeight(): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.removeItem(STORAGE_KEY_DRAG_HEIGHT)
  } catch {}
}

export function persistComposerHeight(heightPx: number): void {
  if (typeof localStorage === "undefined") return
  const rounded = Math.round(heightPx)
  if (rounded < MIN_HEIGHT_PX || rounded > MAX_HEIGHT_PX) return
  try {
    localStorage.setItem(storageKey(isDesktopViewport()), String(rounded))
  } catch {}
}
