import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MOBILE_BREAKPOINT } from "@/hooks/use-mobile"
import {
  applyPersistedComposerHeight,
  persistComposerHeight,
  loadMobileComposerDragHeight,
  persistMobileComposerDragHeight,
} from "./composer-height-storage"

const DESKTOP_KEY = "threa:composer-height:desktop"
const MOBILE_KEY = "threa:composer-height:mobile"

// Match the exact query `isDesktopViewport` issues. A loose `includes("min-width")`
// match would let a regressed breakpoint value (or query shape) still flip
// desktop detection and pass — this fails instead (INV-23). Built from the
// shared constant so a deliberate breakpoint change doesn't false-fail.
const DESKTOP_MEDIA_QUERY = `(min-width: ${MOBILE_BREAKPOINT}px)`

function stubViewport(isDesktop: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === DESKTOP_MEDIA_QUERY ? isDesktop : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

function rootComposerHeight(): string {
  return document.documentElement.style.getPropertyValue("--composer-height")
}

// Node 25 ships a file-backed `localStorage` global that shadows jsdom's and
// throws on mutation without `--localstorage-file`. Back the module's storage
// with a plain Map so the test exercises real read/write behaviour.
function stubStorage() {
  const store = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  })
}

beforeEach(() => {
  stubStorage()
  document.documentElement.style.removeProperty("--composer-height")
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("applyPersistedComposerHeight", () => {
  it("falls back to the taller desktop default on desktop when nothing is persisted", () => {
    stubViewport(true)
    applyPersistedComposerHeight()
    expect(rootComposerHeight()).toBe("144px")
  })

  it("raises a too-small persisted desktop value to the desktop floor", () => {
    stubViewport(true)
    localStorage.setItem(DESKTOP_KEY, "60")
    applyPersistedComposerHeight()
    expect(rootComposerHeight()).toBe("120px")
  })
})

describe("persistComposerHeight", () => {
  it("writes the measured height to the active viewport's key", () => {
    stubViewport(true)
    persistComposerHeight(150)
    expect(localStorage.getItem(DESKTOP_KEY)).toBe("150")
    expect(localStorage.getItem(MOBILE_KEY)).toBeNull()
  })
})

describe("mobile composer drag height", () => {
  const DRAG_KEY = "threa:composer-drag-height"

  beforeEach(() => {
    localStorage.clear()
  })

  it("round-trips the dragged height", () => {
    persistMobileComposerDragHeight(287.4)
    expect(localStorage.getItem(DRAG_KEY)).toBe("287")
    expect(loadMobileComposerDragHeight()).toBe(287)
  })
})
