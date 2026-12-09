import { createContext, useContext, useState, useCallback, useMemo, useRef, useEffect, type ReactNode } from "react"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useAccountScopeOptional } from "@/auth/account-scope"

type SidebarState = "collapsed" | "preview" | "pinned"

type SidebarOpenState = "open" | "collapsed"

type CollapseState = "open" | "collapsed"

interface SidebarPersistedState {
  openState: SidebarOpenState
  width: number
  sectionStates: Record<string, CollapseState>
}

export const MIN_SIDEBAR_WIDTH = 200
export const MAX_SIDEBAR_WIDTH = 500
export const SIDEBAR_COLLAPSE_THRESHOLD = MIN_SIDEBAR_WIDTH - 50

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
  state: SidebarState
  width: number
  sectionStates: Record<string, CollapseState>
  getSectionState: (section: string, defaultState?: CollapseState) => CollapseState
  isMobile: boolean
  isHovering: boolean
  isResizing: boolean
  showPreview: () => void
  hidePreview: () => void
  togglePinned: () => void
  collapse: () => void
  collapseOnMobile: () => void
  setHovering: (hovering: boolean) => void
  startResizing: () => void
  stopResizing: () => void
  setWidth: (width: number) => void
  toggleSectionState: (section: string, defaultState?: CollapseState) => void
  setSectionState: (section: string, state: CollapseState) => void
  registerOpenMenu: (close: () => void) => () => void
  dismissMenus: () => void
}

const SidebarContext = createContext<SidebarContextValue | null>(null)

type SidebarControls = Pick<SidebarContextValue, "collapseOnMobile" | "registerOpenMenu">

const SidebarControlsContext = createContext<SidebarControls | null>(null)

const HIDE_DELAY_MS = 150

interface SidebarProviderProps {
  children: ReactNode
}

interface LegacyPersistedShape {
  collapsedSections?: unknown
  quickLinksState?: unknown
}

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

  if (Array.isArray(parsed.collapsedSections)) {
    for (const key of parsed.collapsedSections) {
      if (typeof key === "string" && !(key in next)) next[key] = "collapsed"
    }
  }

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
  } catch {}
  return DEFAULT_PERSISTED_STATE
}

function storeState(key: string, state: SidebarPersistedState): void {
  try {
    localStorage.setItem(key, JSON.stringify(state))
  } catch {}
}

export function SidebarProvider({ children }: SidebarProviderProps) {
  const accountScope = useAccountScopeOptional()
  const storageKey = accountScope?.activeWorkosUserId
    ? `${SIDEBAR_STATE_KEY}:${accountScope.activeWorkosUserId}`
    : SIDEBAR_STATE_KEY

  const [persistedState, setPersistedState] = useState<SidebarPersistedState>(() => getStoredState(storageKey))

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

  const togglePinned = useCallback(() => {
    clearHideTimeout()
    if (isMobile && state === "collapsed" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    if (state === "pinned" || (state === "preview" && isMobile)) dismissMenus()
    setState((current) => {
      let next: SidebarState
      if (current === "pinned") {
        next = "collapsed"
      } else if (current === "preview") {
        next = isMobile ? "collapsed" : "pinned"
      } else if (isMobile) {
        next = "preview"
      } else {
        next = "pinned"
      }
      if (!isMobile) {
        updatePersistedState({ openState: next === "pinned" ? "open" : "collapsed" })
      }
      return next
    })
  }, [clearHideTimeout, dismissMenus, isMobile, state, updatePersistedState])

  const collapse = useCallback(() => {
    clearHideTimeout()
    dismissMenus()
    setState("collapsed")
    if (!isMobile) {
      updatePersistedState({ openState: "collapsed" })
    }
  }, [clearHideTimeout, dismissMenus, isMobile, updatePersistedState])

  const collapseOnMobile = useCallback(() => {
    if (isMobile) collapse()
  }, [isMobile, collapse])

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

export function useOptionalSidebarControls(): SidebarControls | null {
  return useContext(SidebarControlsContext)
}

export type { CollapseState }
