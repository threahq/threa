import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useVisualViewport } from "./use-visual-viewport"

class FakeVisualViewport extends EventTarget {
  height: number
  width: number
  offsetTop: number
  offsetLeft: number
  pageLeft: number
  pageTop: number
  scale: number
  constructor(height: number) {
    super()
    this.height = height
    this.width = 360
    this.offsetTop = 0
    this.offsetLeft = 0
    this.pageLeft = 0
    this.pageTop = 0
    this.scale = 1
  }
  emitResize() {
    this.dispatchEvent(new Event("resize"))
  }
}

const INNER_HEIGHT_DEFAULT = 800
const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport")
const originalInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")

let fakeVV: FakeVisualViewport
let innerHeight: number

function setInnerHeight(h: number) {
  innerHeight = h
}

describe("useVisualViewport", () => {
  beforeEach(() => {
    innerHeight = INNER_HEIGHT_DEFAULT
    fakeVV = new FakeVisualViewport(INNER_HEIGHT_DEFAULT)

    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      get: () => innerHeight,
    })
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      get: () => fakeVV,
    })

    document.documentElement.style.removeProperty("--viewport-height")
  })

  afterEach(() => {
    if (originalVisualViewport) {
      Object.defineProperty(window, "visualViewport", originalVisualViewport)
    } else {
      Reflect.deleteProperty(window, "visualViewport")
    }
    if (originalInnerHeight) {
      Object.defineProperty(window, "innerHeight", originalInnerHeight)
    }
    document.documentElement.style.removeProperty("--viewport-height")
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it("reports keyboard open when the visual viewport shrinks well below layout viewport", () => {
    fakeVV.height = 800
    const { result } = renderHook(() => useVisualViewport(true))
    expect(result.current).toBe(false)

    const input = document.createElement("input")
    document.body.appendChild(input)
    input.focus()

    act(() => {
      fakeVV.height = 500
      fakeVV.emitResize()
    })
    expect(result.current).toBe(true)

    act(() => {
      fakeVV.height = 800
      fakeVV.emitResize()
    })
    expect(result.current).toBe(false)

    input.remove()
  })

  it("ignores phantom visual-viewport shrink when no editable element is focused", () => {
    fakeVV.height = 800
    const { result } = renderHook(() => useVisualViewport(true))
    expect(document.documentElement.style.getPropertyValue("--viewport-height")).toBe("800px")

    act(() => {
      fakeVV.height = 500
      fakeVV.emitResize()
    })

    expect(result.current).toBe(false)
    expect(document.documentElement.style.getPropertyValue("--viewport-height")).toBe("800px")
  })

  it("debounces viewport growth into a single settled write (Chrome Android keyboard close)", () => {
    vi.useFakeTimers()
    const getVH = () => document.documentElement.style.getPropertyValue("--viewport-height")

    setInnerHeight(436)
    fakeVV.height = 436
    renderHook(() => useVisualViewport(true))
    expect(getVH()).toBe("436px")

    act(() => {
      setInnerHeight(521)
      fakeVV.height = 521
      fakeVV.emitResize()
    })
    expect(getVH()).toBe("436px")

    act(() => vi.advanceTimersByTime(100))
    act(() => {
      setInnerHeight(753)
      fakeVV.height = 753
      fakeVV.emitResize()
    })
    act(() => vi.advanceTimersByTime(100))
    expect(getVH()).toBe("436px")

    act(() => {
      setInnerHeight(725)
      fakeVV.height = 725
      fakeVV.emitResize()
    })
    act(() => vi.advanceTimersByTime(200))
    expect(getVH()).toBe("725px")
  })

  it("applies a shrink immediately even while a growth is pending (keyboard reopens mid-close)", () => {
    vi.useFakeTimers()
    const getVH = () => document.documentElement.style.getPropertyValue("--viewport-height")

    setInnerHeight(436)
    fakeVV.height = 436
    renderHook(() => useVisualViewport(true))
    expect(getVH()).toBe("436px")

    act(() => {
      setInnerHeight(725)
      fakeVV.height = 725
      fakeVV.emitResize()
    })
    expect(getVH()).toBe("436px")

    act(() => {
      setInnerHeight(420)
      fakeVV.height = 420
      fakeVV.emitResize()
    })
    expect(getVH()).toBe("420px")

    act(() => vi.advanceTimersByTime(300))
    expect(getVH()).toBe("420px")
  })

  it("restores the full height immediately on blur and ignores stale keyboard-open reports", async () => {
    const getVH = () => document.documentElement.style.getPropertyValue("--viewport-height")
    const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

    setInnerHeight(800)
    fakeVV.height = 800
    renderHook(() => useVisualViewport(true))

    const input = document.createElement("input")
    document.body.appendChild(input)
    input.focus()

    act(() => {
      fakeVV.height = 500
      fakeVV.emitResize()
    })
    expect(getVH()).toBe("500px")

    await act(async () => {
      input.blur()
      await nextTask()
    })
    expect(getVH()).toBe("800px")

    act(() => {
      setInnerHeight(520)
      fakeVV.height = 520
      fakeVV.emitResize()
    })
    expect(getVH()).toBe("800px")

    act(() => {
      setInnerHeight(800)
      fakeVV.height = 800
      fakeVV.emitResize()
    })
    expect(getVH()).toBe("800px")

    input.remove()
  })

  it("should re-measure --viewport-height when the page becomes visible", async () => {
    const getVH = () => document.documentElement.style.getPropertyValue("--viewport-height")
    renderHook(() => useVisualViewport(true))
    expect(getVH()).toBe("800px")

    setInnerHeight(700)
    fakeVV.height = 700
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"))
    })

    await waitFor(() => expect(getVH()).toBe("700px"))
  })
})

describe("useVisualViewport on iOS WebKit", () => {
  const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport")
  const originalInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform")

  let fakeVV: FakeVisualViewport
  let innerHeight: number

  beforeEach(() => {
    innerHeight = INNER_HEIGHT_DEFAULT
    fakeVV = new FakeVisualViewport(INNER_HEIGHT_DEFAULT)

    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => innerHeight })
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fakeVV })
    Object.defineProperty(navigator, "platform", { configurable: true, get: () => "iPhone" })

    document.documentElement.style.removeProperty("--viewport-height")
  })

  afterEach(() => {
    if (originalVisualViewport) Object.defineProperty(window, "visualViewport", originalVisualViewport)
    else Reflect.deleteProperty(window, "visualViewport")
    if (originalInnerHeight) Object.defineProperty(window, "innerHeight", originalInnerHeight)
    if (originalPlatform) Object.defineProperty(navigator, "platform", originalPlatform)
    else Reflect.deleteProperty(navigator, "platform")
    document.documentElement.style.removeProperty("--viewport-height")
    vi.restoreAllMocks()
  })

  it("never writes --viewport-height — even on a real keyboard open", () => {
    const { result } = renderHook(() => useVisualViewport(true))
    expect(document.documentElement.style.getPropertyValue("--viewport-height")).toBe("")

    const editable = document.createElement("div")
    editable.contentEditable = "true"
    Object.defineProperty(editable, "isContentEditable", { configurable: true, get: () => true })
    editable.tabIndex = 0
    document.body.appendChild(editable)
    editable.focus()

    act(() => {
      fakeVV.height = 500
      fakeVV.emitResize()
    })

    expect(result.current).toBe(true)
    expect(document.documentElement.style.getPropertyValue("--viewport-height")).toBe("")

    editable.remove()
  })

  it("should stay passive on iPadOS reporting MacIntel with touch points", () => {
    Object.defineProperty(navigator, "platform", { configurable: true, get: () => "MacIntel" })
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 })
    try {
      renderHook(() => useVisualViewport(true))
      expect(document.documentElement.style.getPropertyValue("--viewport-height")).toBe("")
    } finally {
      Reflect.deleteProperty(navigator, "maxTouchPoints")
    }
  })
})
