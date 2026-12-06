import { createContext, useContext, useState, useCallback, useMemo, useRef, useEffect, type ReactNode } from "react"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useAccountScopeOptional } from "@/auth/account-scope"

/**
 * Sidebar states:
 * - collapsed: content hidden; an invisible viewport-edge target opens preview
 * - preview: user-defined width, positioned absolutely (doesn't push content), triggered by hover
 * - pinned: user-defined width, positioned normally (pushes main content)
 */
type SidebarState = "collapsed" | "preview" | "pinned"

/** Simplified open state for persistence (preview is transient) */
type SidebarOpenState = "open" | "collapsed"

/**
 * Binary open/collapsed state for a collapsible sidebar section.
 * Sections with activity still surface an aggregate badge when collapsed so
 * the user's attention is pulled to them.
 */
type CollapseState = "open" | "collapsed"

/** Persisted sidebar state (single localStorage key) */
interface SidebarPersistedState {
  openState: SidebarOpenState
  width: number
  /** Per-section open/collapsed state. Absent keys fall back to per-section defaults at the callsite. */
  sectionStates: Record<string, CollapseState>
}

export const MIN_SIDEBAR_WIDTH = 200
export const MAX_SIDEBAR_WIDTH = 500
export const SIDEBAR_COLLAPSE_THRESHOLD = MIN_SIDEBAR_WIDTH - 50

/**
 * The widest the sidebar may be right now: `min(500px, half the viewport)`. How
 * wide is too wide is the user's call, but never more than half the window — on a
 * small desktop window a flat 500px would swallow the content pane.
 */
export function sidebarWidthCap(viewportWidth?: number): number {
  const viewport = viewportWidth ?? (typeof window === "undefined" ? MAX_SIDEBAR_WIDTH * 2 : window.innerWidth)
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(viewport / 2)))
}

export function clampSidebarWidth(width: number): number {
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(sidebarWidthCap(), width))
}
const DEFAULT_SIDEBAR_WIDTH = 260
const SIDEBAR_STATE_KEY = "threa-sidebar-state"

const DEFAULT_PERSISTED_STATE: SidebarPersistedState = {
  openState: "open",
  width: DEFAULT_SIDEBAR_WIDTH,
  sectionStates: {
    "quick-links": "open",
    other: "collapsed",
  },
}

interface SidebarContextValue {
  /** Current sidebar state */
  state: SidebarState
  /** Current sidebar width in pixels */
  width: number
  /** Open/collapsed state per section key. Use `getSectionState` for reads with defaults. */
  sectionStates: Record<string, CollapseState>
  /** Read a section's state, falling back to the provided default (default: "open"). */
  getSectionState: (section: string, defaultState?: CollapseState) => CollapseState
  /**
   * Whether the sidebar uses its overlay treatment: a narrow viewport OR a
   * touch-primary device (coarse primary pointer) — so an iPad in landscape
   * (wide but finger-driven) gets the swipeable overlay sidebar, while a
   * touch-capable but mouse-primary laptop stays on the pinned desktop layout.
   */
  isMobile: boolean
  /** Whether sidebar is currently being hovered (for hover margin behavior) */
  isHovering: boolean
  /** Whether sidebar is currently being resized */
  isResizing: boolean
  /** Show preview state on hover (only from collapsed) */
  showPreview: () => void
  /** Hide preview state after delay */
  hidePreview: () => void
  /** Toggle between collapsed and pinned */
  togglePinned: () => void
  /** Collapse the sidebar (from pinned) */
  collapse: () => void
  /** Collapse the sidebar only when on mobile (no-op on desktop) */
  collapseOnMobile: () => void
  /** Set hovering state */
  setHovering: (hovering: boolean) => void
  /** Start resizing */
  startResizing: () => void
  /** Stop resizing */
  stopResizing: () => void
  /** Set sidebar width */
  setWidth: (width: number) => void
  /**
   * Flip a section between open and collapsed.
   * If no state has been stored yet, flips from `defaultState` (default: "open").
   */
  toggleSectionState: (section: string, defaultState?: CollapseState) => void
  /** Force a section to a specific state without toggling. */
  setSectionState: (section: string, state: CollapseState) => void
  /**
   * Register an open menu rooted in the sidebar. Menus render in portals and
   * outlive the sidebar's DOM, so an open one holds off the hover-preview
   * timer and is closed by `dismissMenus`. Returns the unregister function.
   */
  registerOpenMenu: (close: () => void) => () => void
  /** Close every registered menu — runs when the sidebar starts closing. */
  dismissMenus: () => void
}

const SidebarContext = createContext<SidebarContextValue | null>(null)

type SidebarControls = Pick<SidebarContextValue, "collapseOnMobile" | "registerOpenMenu">

// The full value changes with every open/close transition; per-row consumers
// read only these handlers, which hold their identity across transitions.
const SidebarControlsContext = createContext<SidebarControls | null>(null)

const HIDE_DELAY_MS = 150

interface SidebarProviderProps {
  children: ReactNode
}

/** Shape of legacy persisted state (pre-binary migration). */
interface LegacyPersistedShape {
  collapsedSections?: unknown
  quickLinksState?: unknown
}

/** Coerce any persisted value (including legacy "auto") into the binary shape. */
function coerceCollapseState(value: unknown): CollapseState | null {
  if (value === "open" || value === "auto") return "open"
  if (value === "collapsed") return "collapsed"
  return null
}

function readSectionStates(
  parsed: Partial<SidebarPersistedState> & LegacyPersistedShape
): Record<string, CollapseState> {
  const next: Record<string, CollapseState> = {}

  if (parsed.sectionStates && typeof parsed.sectionStates === "object") {
    for (const [key, value] of Object.entries(parsed.sectionStates)) {
      const coerced = coerceCollapseState(value)
      if (coerced) next[key] = coerced
    }
  }

  // Migrate legacy `collapsedSections: string[]` — each entry becomes "collapsed"
  if (Array.isArray(parsed.collapsedSections)) {
    for (const key of parsed.collapsedSections) {
      if (typeof key === "string" && !(key in next)) next[key] = "collapsed"
    }
  }

  // Migrate legacy `quickLinksState` if present and the new key isn't set
  const legacyQuickLinks = coerceCollapseState(parsed.quickLinksState)
  if (legacyQuickLinks && !("quick-links" in next)) {
    next["quick-links"] = legacyQuickLinks
  }

  return Object.keys(next).length > 0 ? next : DEFAULT_PERSISTED_STATE.sectionStates
}

function getStoredState(key: string): SidebarPersistedState {
  try {
    const stored = localStorage.getItem(key)
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<SidebarPersistedState> & LegacyPersistedShape
      return {
        openState: parsed.openState === "collapsed" ? "collapsed" : "open",
        width:
          typeof parsed.width === "number" && parsed.width >= MIN_SIDEBAR_WIDTH
            ? clampSidebarWidth(parsed.width)
            : DEFAULT_PERSISTED_STATE.width,
        sectionStates: readSectionStates(parsed),
      }
    }
  } catch {
    // localStorage not available or invalid JSON
  }
  return DEFAULT_PERSISTED_STATE
}

function storeState(key: string, state: SidebarPersistedState): void {
  try {
    localStorage.setItem(key, JSON.stringify(state))
  } catch {
    // localStorage not available
  }
}

export function SidebarProvider({ children }: SidebarProviderProps) {
  // Account-scoped storage key so each logged-in account keeps its own sidebar
  // layout. Falls back to the un-namespaced key pre-auth and in isolated unit
  // tests (no AccountScopeProvider), preserving prior behavior there.
  const accountScope = useAccountScopeOptional()
  const storageKey = accountScope?.activeWorkosUserId
    ? `${SIDEBAR_STATE_KEY}:${accountScope.activeWorkosUserId}`
    : SIDEBAR_STATE_KEY

  const [persistedState, setPersistedState] = useState<SidebarPersistedState>(() => getStoredState(storageKey))

  // Runtime state (preview is transient, not persisted).
  // Overlay sidebar treatment applies to narrow viewports AND touch-PRIMARY
  // devices — a touch-CAPABLE laptop is mouse-primary and stays pinned, which
  // is why the breadth is coarse-PRIMARY, not touch-capable. The board float
  // gate shares this exact predicate so the two can't drift.
  const isMobile = useIsMobileOrCoarse()
  const [state, setState] = useState<SidebarState>(() =>
    isMobile || persistedState.openState === "collapsed" ? "collapsed" : "pinned"
  )
  const [isHovering, setIsHovering] = useState(false)
  const isHoveringRef = useRef(false)
  const [isResizing, setIsResizing] = useState(false)
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const openMenusRef = useRef(new Set<() => void>())

  const updatePersistedState = useCallback(
    (updates: Partial<SidebarPersistedState>) => {
      setPersistedState((current) => {
        const next = { ...current, ...updates }
        storeState(storageKey, next)
        return next
      })
    },
    [storageKey]
  )

  // Collapses in the render that first sees the phone layout: an effect would
  // commit one frame of the desktop's pinned sidebar as an open phone overlay,
  // and its history entry would be pushed and then popped.
  const [wasMobile, setWasMobile] = useState(isMobile)
  if (isMobile !== wasMobile) {
    setWasMobile(isMobile)
    if (isMobile) setState("collapsed")
  }

  const clearHideTimeout = useCallback(() => {
    if (hideTimeoutRef.current) {
      clearTimeout(hideTimeoutRef.current)
      hideTimeoutRef.current = null
    }
  }, [])

  const showPreview = useCallback(() => {
    clearHideTimeout()
    // Dismiss mobile keyboard when opening sidebar
    if (isMobile && state === "collapsed" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    setState((current) => {
      if (current === "collapsed") {
        return "preview"
      }
      return current
    })
  }, [clearHideTimeout, isMobile, state])

  const hidePreview = useCallback(() => {
    clearHideTimeout()
    hideTimeoutRef.current = setTimeout(() => {
      setState((current) => {
        if (current === "preview") {
          return "collapsed"
        }
        return current
      })
    }, HIDE_DELAY_MS)
  }, [clearHideTimeout])

  const dismissMenus = useCallback(() => {
    for (const close of [...openMenusRef.current]) close()
  }, [])

  // Toggle between collapsed and pinned (or preview on mobile).
  // On desktop, toggling while in preview (hover) locks it to pinned instead
  // of collapsing — otherwise the active hover would immediately re-open
  // preview and the sidebar would appear to flicker.
  const togglePinned = useCallback(() => {
    clearHideTimeout()
    // Dismiss mobile keyboard when opening sidebar
    if (isMobile && state === "collapsed" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    if (state === "pinned" || (state === "preview" && isMobile)) dismissMenus()
    setState((current) => {
      let next: SidebarState
      if (current === "pinned") {
        next = "collapsed"
      } else if (current === "preview") {
        // Desktop: lock hover-preview as pinned. Mobile: preview acts as
        // "open", so toggling closes it.
        next = isMobile ? "collapsed" : "pinned"
      } else if (isMobile) {
        next = "preview"
      } else {
        next = "pinned"
      }
      // Persist the open state (not preview which is transient)
      if (!isMobile) {
        updatePersistedState({ openState: next === "pinned" ? "open" : "collapsed" })
      }
      return next
    })
  }, [clearHideTimeout, dismissMenus, isMobile, state, updatePersistedState])

  // Collapse the sidebar (skip localStorage persist on mobile to preserve desktop preference)
  const collapse = useCallback(() => {
    clearHideTimeout()
    dismissMenus()
    setState("collapsed")
    if (!isMobile) {
      updatePersistedState({ openState: "collapsed" })
    }
  }, [clearHideTimeout, dismissMenus, isMobile, updatePersistedState])

  // Collapse only when on mobile — safe to call unconditionally from click handlers
  const collapseOnMobile = useCallback(() => {
    if (isMobile) collapse()
  }, [isMobile, collapse])

  // Track hovering state (don't hide when resizing or menu is open)
  const setHovering = useCallback(
    (hovering: boolean) => {
      setIsHovering(hovering)
      isHoveringRef.current = hovering
      if (hovering) {
        showPreview()
      } else if (!isResizing && openMenusRef.current.size === 0) {
        hidePreview()
      }
    },
    [showPreview, hidePreview, isResizing]
  )

  const registerOpenMenu = useCallback(
    (close: () => void) => {
      clearHideTimeout()
      openMenusRef.current.add(close)
      return () => {
        openMenusRef.current.delete(close)
        if (openMenusRef.current.size === 0 && !isHoveringRef.current) {
          hidePreview()
        }
      }
    },
    [clearHideTimeout, hidePreview]
  )

  const startResizing = useCallback(() => {
    setIsResizing(true)
  }, [])

  const stopResizing = useCallback(() => {
    setIsResizing(false)
  }, [])

  const setWidth = useCallback(
    (newWidth: number) => {
      // If dragging back up from collapsed state, re-expand
      setState((currentState) => {
        if (currentState === "collapsed" && newWidth >= MIN_SIDEBAR_WIDTH) {
          updatePersistedState({ openState: "open" })
          return "pinned"
        }
        if (currentState !== "collapsed" && newWidth < SIDEBAR_COLLAPSE_THRESHOLD) {
          updatePersistedState({ openState: "collapsed" })
          return "collapsed"
        }
        return currentState
      })

      if (newWidth >= SIDEBAR_COLLAPSE_THRESHOLD) {
        updatePersistedState({ width: clampSidebarWidth(newWidth) })
      }
    },
    [updatePersistedState]
  )

  const getSectionState = useCallback(
    (section: string, defaultState: CollapseState = "open"): CollapseState => {
      return persistedState.sectionStates[section] ?? defaultState
    },
    [persistedState.sectionStates]
  )

  const toggleSectionState = useCallback(
    (section: string, defaultState: CollapseState = "open") => {
      setPersistedState((current) => {
        const fromState = current.sectionStates[section] ?? defaultState
        const next = {
          ...current,
          sectionStates: {
            ...current.sectionStates,
            [section]: fromState === "open" ? "collapsed" : "open",
          } satisfies Record<string, CollapseState>,
        }
        storeState(storageKey, next)
        return next
      })
    },
    [storageKey]
  )

  const setSectionState = useCallback(
    (section: string, state: CollapseState) => {
      setPersistedState((current) => {
        if (current.sectionStates[section] === state) return current
        const next = {
          ...current,
          sectionStates: { ...current.sectionStates, [section]: state },
        }
        storeState(storageKey, next)
        return next
      })
    },
    [storageKey]
  )

  useEffect(() => {
    return () => {
      if (hideTimeoutRef.current) {
        clearTimeout(hideTimeoutRef.current)
      }
    }
  }, [])

  const value = useMemo(
    () => ({
      state,
      width: persistedState.width,
      sectionStates: persistedState.sectionStates,
      getSectionState,
      isMobile,
      isHovering,
      isResizing,
      showPreview,
      hidePreview,
      togglePinned,
      collapse,
      collapseOnMobile,
      setHovering,
      startResizing,
      stopResizing,
      setWidth,
      toggleSectionState,
      setSectionState,
      registerOpenMenu,
      dismissMenus,
    }),
    [
      state,
      persistedState.width,
      persistedState.sectionStates,
      getSectionState,
      isMobile,
      isHovering,
      isResizing,
      showPreview,
      hidePreview,
      togglePinned,
      collapse,
      collapseOnMobile,
      setHovering,
      startResizing,
      stopResizing,
      setWidth,
      toggleSectionState,
      setSectionState,
      registerOpenMenu,
      dismissMenus,
    ]
  )

  const controls = useMemo(() => ({ collapseOnMobile, registerOpenMenu }), [collapseOnMobile, registerOpenMenu])

  return (
    <SidebarContext.Provider value={value}>
      <SidebarControlsContext.Provider value={controls}>{children}</SidebarControlsContext.Provider>
    </SidebarContext.Provider>
  )
}

export function useSidebar() {
  const context = useContext(SidebarContext)
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider")
  }
  return context
}

export function useSidebarControls(): SidebarControls {
  const controls = useOptionalSidebarControls()
  if (!controls) {
    throw new Error("useSidebarControls must be used within a SidebarProvider")
  }
  return controls
}

/**
 * Null with no provider above. The sidebar's action menus register an open
 * menu so a swipe-close can dismiss it; with no sidebar there is nothing to
 * close, so nothing to register. Only specs mounting a card bare hit this —
 * the app mounts SidebarProvider once, above every surface.
 */
export function useOptionalSidebarControls(): SidebarControls | null {
  return useContext(SidebarControlsContext)
}

export type { CollapseState }
