import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { render, renderHook, act } from "@testing-library/react"
import { useSyncExternalStore, type ReactNode } from "react"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import * as mobileModule from "@/hooks/use-mobile"
import {
  HistoryBackClose,
  __resetOverlayHistoryForTests,
  attachOverlayHistoryRouter,
} from "@/components/ui/history-back-close"
import { SidebarProvider, useSidebar, useSidebarControls } from "./sidebar-context"

const SIDEBAR_STATE_KEY = "threa-sidebar-state"

function wrapper({ children }: { children: ReactNode }) {
  return <SidebarProvider>{children}</SidebarProvider>
}

describe("SidebarContext.togglePinned (desktop)", () => {
  it("locks a hover-preview sidebar as pinned instead of collapsing it", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    // Start from collapsed → hover opens preview
    act(() => result.current.collapse())
    act(() => result.current.setHovering(true))
    expect(result.current.state).toBe("preview")

    // While still hovering, toggling should LOCK it as pinned, not collapse
    act(() => result.current.togglePinned())
    expect(result.current.state).toBe("pinned")
  })

  it("collapses a pinned sidebar", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    // Force pinned first (default state from a fresh provider may be pinned,
    // but explicitly ensure it).
    if (result.current.state !== "pinned") {
      act(() => result.current.togglePinned())
    }
    expect(result.current.state).toBe("pinned")

    act(() => result.current.togglePinned())
    expect(result.current.state).toBe("collapsed")
  })

  it("expands a collapsed sidebar to pinned", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.collapse())
    expect(result.current.state).toBe("collapsed")

    act(() => result.current.togglePinned())
    expect(result.current.state).toBe("pinned")
  })
})

describe("useSidebarControls", () => {
  it("should not re-render its consumers when the sidebar collapses or opens", () => {
    let sidebar: ReturnType<typeof useSidebar> | null = null
    let controlsRenders = 0
    function SidebarDriver() {
      sidebar = useSidebar()
      return null
    }
    function ControlsConsumer() {
      useSidebarControls()
      controlsRenders++
      return null
    }
    render(
      <SidebarProvider>
        <SidebarDriver />
        <ControlsConsumer />
      </SidebarProvider>
    )
    controlsRenders = 0

    act(() => sidebar!.collapse())
    act(() => sidebar!.togglePinned())

    expect({ state: sidebar!.state, controlsRenders }).toEqual({ state: "pinned", controlsRenders: 0 })
  })
})

describe("SidebarContext on a desktop-to-phone resize", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    __resetOverlayHistoryForTests()
  })

  function PhoneSidebarHistoryEntry() {
    const { isMobile, state, collapse } = useSidebar()
    return isMobile ? <HistoryBackClose open={state !== "collapsed"} onClose={collapse} /> : null
  }

  it("collapses a pinned sidebar without pushing and popping a phone history entry", async () => {
    localStorage.removeItem(SIDEBAR_STATE_KEY)
    let mobile = false
    const listeners = new Set<() => void>()
    vi.spyOn(mobileModule, "useIsMobile").mockImplementation(() =>
      useSyncExternalStore(
        (onChange) => {
          listeners.add(onChange)
          return () => listeners.delete(onChange)
        },
        () => mobile
      )
    )
    const router = createMemoryRouter(
      [
        {
          path: "*",
          element: (
            <SidebarProvider>
              <PhoneSidebarHistoryEntry />
            </SidebarProvider>
          ),
        },
      ],
      { initialEntries: ["/drafts"] }
    )
    attachOverlayHistoryRouter(router)
    const historyActions: string[] = []
    router.subscribe((routerState) => historyActions.push(routerState.historyAction))
    render(<RouterProvider router={router} />)

    await act(async () => {
      mobile = true
      for (const onChange of listeners) onChange()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    expect(historyActions).toEqual([])
  })
})

describe("SidebarContext.registerOpenMenu", () => {
  it("cancels a pending preview hide so the sidebar stays under the menu", () => {
    vi.useFakeTimers()
    try {
      const { result } = renderHook(() => useSidebar(), { wrapper })
      act(() => result.current.collapse())
      act(() => result.current.setHovering(true))
      act(() => result.current.setHovering(false))
      expect(result.current.state).toBe("preview")

      let unregister = () => {}
      act(() => {
        unregister = result.current.registerOpenMenu(() => {})
      })
      act(() => vi.advanceTimersByTime(1_000))
      expect(result.current.state).toBe("preview")

      act(() => unregister())
      act(() => vi.advanceTimersByTime(1_000))
      expect(result.current.state).toBe("collapsed")
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("SidebarContext.dismissMenus", () => {
  it("collapse closes every registered menu and forgets one that unregistered", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })
    const first = vi.fn()
    const second = vi.fn()
    const gone = vi.fn()

    let unregisterGone = () => {}
    act(() => {
      result.current.registerOpenMenu(first)
      result.current.registerOpenMenu(second)
      unregisterGone = result.current.registerOpenMenu(gone)
    })
    act(() => unregisterGone())

    act(() => result.current.collapse())

    expect({ first: first.mock.calls.length, second: second.mock.calls.length, gone: gone.mock.calls.length }).toEqual({
      first: 1,
      second: 1,
      gone: 0,
    })
    expect(result.current.state).toBe("collapsed")
  })

  it("togglePinned closes menus when it collapses, not when it opens", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })
    const close = vi.fn()

    act(() => result.current.collapse())
    act(() => {
      result.current.registerOpenMenu(close)
    })
    act(() => result.current.togglePinned())
    expect({ state: result.current.state, closed: close.mock.calls.length }).toEqual({ state: "pinned", closed: 0 })

    act(() => result.current.togglePinned())
    expect({ state: result.current.state, closed: close.mock.calls.length }).toEqual({ state: "collapsed", closed: 1 })
  })
})

describe("SidebarContext.setWidth", () => {
  const viewportWidth = window.innerWidth

  beforeEach(() => {
    localStorage.removeItem(SIDEBAR_STATE_KEY)
    window.innerWidth = viewportWidth
  })

  it("clamps a non-collapsing resize to the minimum width", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.setWidth(175))

    expect({ state: result.current.state, width: result.current.width }).toEqual({
      state: "pinned",
      width: 200,
    })
  })

  it("collapses below the resize-to-minimize threshold", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.setWidth(149))

    expect(result.current.state).toBe("collapsed")
  })

  it("clamps to the 500px ceiling on a wide window", () => {
    window.innerWidth = 1600
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.setWidth(900))

    expect(result.current.width).toBe(500)
  })

  it("clamps to half the window when that is narrower than the ceiling", () => {
    window.innerWidth = 800
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.setWidth(900))

    expect(result.current.width).toBe(400)
  })
})

describe("SidebarContext.toggleSectionState", () => {
  beforeEach(() => {
    localStorage.removeItem(SIDEBAR_STATE_KEY)
  })

  it("quick-links defaults to open", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })
    expect(result.current.getSectionState("quick-links", "open")).toBe("open")
  })

  it("other section defaults to collapsed", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })
    expect(result.current.getSectionState("other", "collapsed")).toBe("collapsed")
  })

  it("unknown sections fall back to the provided default", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })
    expect(result.current.getSectionState("channels")).toBe("open")
    expect(result.current.getSectionState("channels:rest", "collapsed")).toBe("collapsed")
  })

  it("flips a section between open and collapsed", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    expect(result.current.getSectionState("quick-links")).toBe("open")

    act(() => result.current.toggleSectionState("quick-links"))
    expect(result.current.getSectionState("quick-links")).toBe("collapsed")

    act(() => result.current.toggleSectionState("quick-links"))
    expect(result.current.getSectionState("quick-links")).toBe("open")
  })

  it("toggles an unknown section starting from its provided default", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.toggleSectionState("channels:rest", "collapsed"))
    expect(result.current.getSectionState("channels:rest", "collapsed")).toBe("open")
  })

  it("persists section states to localStorage", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.toggleSectionState("quick-links"))

    const raw = localStorage.getItem(SIDEBAR_STATE_KEY)
    expect(raw).toBeTruthy()
    const parsed = JSON.parse(raw as string)
    expect(parsed.sectionStates["quick-links"]).toBe("collapsed")
  })

  it("persists nested subsection states alongside parent sections", () => {
    const { result } = renderHook(() => useSidebar(), { wrapper })

    act(() => result.current.toggleSectionState("channels:rest", "collapsed"))
    act(() => result.current.toggleSectionState("other:rest", "collapsed"))

    const raw = localStorage.getItem(SIDEBAR_STATE_KEY)
    const parsed = JSON.parse(raw as string)
    expect(parsed.sectionStates["channels:rest"]).toBe("open")
    expect(parsed.sectionStates["other:rest"]).toBe("open")
  })

  it("rehydrates nested subsection states across provider remounts", () => {
    const first = renderHook(() => useSidebar(), { wrapper })
    act(() => first.result.current.toggleSectionState("scratchpads:rest", "collapsed"))
    first.unmount()

    const second = renderHook(() => useSidebar(), { wrapper })
    expect(second.result.current.getSectionState("scratchpads:rest", "collapsed")).toBe("open")
  })

  it("migrates legacy collapsedSections into sectionStates", () => {
    localStorage.setItem(
      SIDEBAR_STATE_KEY,
      JSON.stringify({
        openState: "open",
        width: 260,
        viewMode: "smart",
        collapsedSections: ["channels", "dms"],
      })
    )

    const { result } = renderHook(() => useSidebar(), { wrapper })
    expect(result.current.getSectionState("channels")).toBe("collapsed")
    expect(result.current.getSectionState("dms")).toBe("collapsed")
  })

  it("migrates legacy quickLinksState into sectionStates['quick-links']", () => {
    localStorage.setItem(
      SIDEBAR_STATE_KEY,
      JSON.stringify({
        openState: "open",
        width: 260,
        viewMode: "smart",
        quickLinksState: "open",
      })
    )

    const { result } = renderHook(() => useSidebar(), { wrapper })
    expect(result.current.getSectionState("quick-links")).toBe("open")
  })

  it("migrates legacy 'auto' values to 'open'", () => {
    localStorage.setItem(
      SIDEBAR_STATE_KEY,
      JSON.stringify({
        openState: "open",
        width: 260,
        viewMode: "smart",
        sectionStates: { "quick-links": "auto", channels: "auto", other: "collapsed" },
      })
    )

    const { result } = renderHook(() => useSidebar(), { wrapper })
    expect(result.current.getSectionState("quick-links")).toBe("open")
    expect(result.current.getSectionState("channels")).toBe("open")
    expect(result.current.getSectionState("other")).toBe("collapsed")
  })

  it("ignores invalid persisted values", () => {
    localStorage.setItem(
      SIDEBAR_STATE_KEY,
      JSON.stringify({
        openState: "open",
        width: 260,
        viewMode: "smart",
        sectionStates: { "quick-links": "nonsense", channels: "collapsed" },
      })
    )

    const { result } = renderHook(() => useSidebar(), { wrapper })
    expect(result.current.getSectionState("quick-links")).toBe("open")
    expect(result.current.getSectionState("channels")).toBe("collapsed")
  })
})
