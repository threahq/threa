import { describe, it, expect, afterEach } from "vitest"
import { act, render, renderHook } from "@testing-library/react"
import { useScrollBehavior } from "./use-scroll-behavior"

type ResizeCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void

function installManualResizeObserver(): { trigger: () => void; restore: () => void } {
  let lastCallback: ResizeCallback | null = null
  const original = global.ResizeObserver
  class ManualResizeObserver {
    constructor(cb: ResizeCallback) {
      lastCallback = cb
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver = ManualResizeObserver as unknown as typeof ResizeObserver
  return {
    trigger: () => lastCallback?.([], {} as ResizeObserver),
    restore: () => {
      global.ResizeObserver = original
    },
  }
}

function makeScrollableDiv(initial: { scrollHeight: number; clientHeight: number; scrollTop?: number }) {
  const el = document.createElement("div")
  let scrollTop = initial.scrollTop ?? 0
  let clientHeight = initial.clientHeight
  let scrollHeight = initial.scrollHeight
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => scrollHeight })
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  })
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = v
    },
  })
  return {
    el,
    get scrollTop() {
      return scrollTop
    },
    setClientHeight: (h: number) => {
      clientHeight = h
    },
    setScrollHeight: (h: number) => {
      scrollHeight = h
    },
  }
}

type HookApi = ReturnType<typeof useScrollBehavior>

function renderHookWithElement(
  options: Parameters<typeof useScrollBehavior>[0],
  element: HTMLDivElement
): { current: HookApi } {
  const ref: { current: HookApi | undefined } = { current: undefined }
  function Probe() {
    const api = useScrollBehavior(options)
    api.scrollContainerRef.current = element
    ref.current = api
    return null
  }
  render(<Probe />)
  if (!ref.current) throw new Error("Probe did not capture the hook return value")
  return ref as { current: HookApi }
}

describe("useScrollBehavior", () => {
  afterEach(() => {})

  it("clears the jump-to-latest state when force-scrolling to the bottom", () => {
    const { result } = renderHook(() =>
      useScrollBehavior({
        isLoading: false,
        itemCount: 100,
      })
    )

    const element = document.createElement("div")
    let scrollTop = 0

    Object.defineProperty(element, "scrollHeight", {
      configurable: true,
      get: () => 1000,
    })
    Object.defineProperty(element, "clientHeight", {
      configurable: true,
      get: () => 100,
    })
    Object.defineProperty(element, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value
      },
    })

    result.current.scrollContainerRef.current = element

    act(() => {
      scrollTop = 0
      result.current.handleScroll()
    })

    expect(result.current.isScrolledFarFromBottom).toBe(true)

    act(() => {
      result.current.scrollToBottom({ force: true })
    })

    expect(scrollTop).toBe(1000)
    expect(result.current.isScrolledFarFromBottom).toBe(false)
  })

  it("shifts scrollTop by the height delta when the container shrinks and user is not at bottom", async () => {
    const { trigger, restore } = installManualResizeObserver()
    try {
      const scrollable = makeScrollableDiv({ scrollHeight: 5000, clientHeight: 800 })
      const apiRef = renderHookWithElement({ isLoading: false, itemCount: 100 }, scrollable.el)

      await new Promise((r) => setTimeout(r, 200))
      scrollable.el.scrollTop = 1000
      act(() => apiRef.current.handleScroll())
      expect(apiRef.current.isScrolledFarFromBottom).toBe(true)

      scrollable.setClientHeight(500)
      act(() => trigger())

      expect(scrollable.scrollTop).toBe(1300)
    } finally {
      restore()
    }
  })

  it("skipInitialScroll leaves the list at the top on first content", () => {
    const scrollable = makeScrollableDiv({ scrollHeight: 5000, clientHeight: 800 })
    const options = { isLoading: false, itemCount: 0, skipInitialScroll: true }
    const ref: { current: HookApi | undefined } = { current: undefined }
    function Probe({ itemCount }: { itemCount: number }) {
      const api = useScrollBehavior({ ...options, itemCount })
      api.scrollContainerRef.current = scrollable.el
      ref.current = api
      return null
    }
    const { rerender } = render(<Probe itemCount={0} />)
    rerender(<Probe itemCount={5} />)

    expect(scrollable.scrollTop).toBe(0)
  })

  it("lets a scroll-up gesture during the opening pins detach from the tail", () => {
    const { trigger, restore } = installManualResizeObserver()
    try {
      const scrollable = makeScrollableDiv({ scrollHeight: 5000, clientHeight: 800 })
      const api = renderHookWithElement({ isLoading: false, itemCount: 100, bottomThreshold: 4 }, scrollable.el)

      scrollable.setScrollHeight(5400)
      act(() => trigger())
      act(() => {
        scrollable.el.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }))
        scrollable.el.scrollTop = 4000
        api.current.handleScroll()
      })
      scrollable.setScrollHeight(5800)
      act(() => trigger())

      expect(scrollable.scrollTop).toBe(4000)
    } finally {
      restore()
    }
  })

  describe("rows arriving while detached", () => {
    type Rows = { itemCount: number; firstItemKey: string; isFetchingOlder?: boolean }

    afterEach(() => {
      delete (CSS as Partial<typeof CSS>).supports
    })

    function landDetached() {
      const scrollable = makeScrollableDiv({ scrollHeight: 4362, clientHeight: 752 })
      const ref: { current: HookApi | undefined } = { current: undefined }
      function Probe({ itemCount, firstItemKey, isFetchingOlder = false }: Rows) {
        const api = useScrollBehavior({
          isLoading: false,
          itemCount,
          firstItemKey,
          isFetchingOlder,
          bottomThreshold: 4,
        })
        api.scrollContainerRef.current = scrollable.el
        ref.current = api
        return null
      }
      const { rerender } = render(<Probe itemCount={50} firstItemKey="event_50" />)
      act(() => {
        ref.current?.disableAutoScroll()
        scrollable.el.scrollTop = 2554
        ref.current?.handleScroll()
      })
      rerender(<Probe itemCount={50} firstItemKey="event_50" isFetchingOlder />)
      rerender(<Probe itemCount={50} firstItemKey="event_50" />)
      return { scrollable, rerender: (rows: Rows) => rerender(<Probe {...rows} />) }
    }

    it("keeps the reader's row and stays detached when the browser anchored the prepend", () => {
      CSS.supports = () => true
      const { scrollable, rerender } = landDetached()

      scrollable.setScrollHeight(6293)
      scrollable.el.scrollTop = 4485
      rerender({ itemCount: 89, firstItemKey: "event_11" })
      const afterPrepend = scrollable.scrollTop

      scrollable.setScrollHeight(6400)
      rerender({ itemCount: 90, firstItemKey: "event_11" })

      expect({ afterPrepend, afterAppend: scrollable.scrollTop }).toEqual({ afterPrepend: 4485, afterAppend: 4485 })
    })
  })

  it("follows rows appended at the bottom while the reader is at the bottom", () => {
    const scrollable = makeScrollableDiv({ scrollHeight: 1000, clientHeight: 800 })
    const ref: { current: HookApi | undefined } = { current: undefined }
    function Probe({ itemCount }: { itemCount: number }) {
      const api = useScrollBehavior({ isLoading: false, itemCount, firstItemKey: "event_1", bottomThreshold: 4 })
      api.scrollContainerRef.current = scrollable.el
      ref.current = api
      return null
    }
    const { rerender } = render(<Probe itemCount={10} />)

    scrollable.setScrollHeight(1200)
    rerender(<Probe itemCount={11} />)
    const following = scrollable.scrollTop

    act(() => ref.current?.disableAutoScroll())
    scrollable.setScrollHeight(1400)
    rerender(<Probe itemCount={12} />)

    expect({ following, afterLanding: scrollable.scrollTop }).toEqual({ following: 1200, afterLanding: 1400 })
  })
})
