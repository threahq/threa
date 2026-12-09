import { describe, it, expect, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useRef } from "react"
import { clampTranslate, fitContain, useZoomPan, zoomToPoint, ZOOM_MAX, ZOOM_STEP } from "./use-zoom-pan"

describe("fitContain", () => {
  it("fits by width when image is wider than container aspect", () => {
    expect(fitContain(200, 100, 500, 500)).toEqual({ w: 500, h: 250 })
  })
})

describe("zoomToPoint", () => {
  it("zoom toward an offset point shifts translate to keep that point anchored", () => {
    expect(zoomToPoint({ scale: 1, tx: 0, ty: 0 }, 2, 100, 0)).toEqual({ scale: 2, tx: -100, ty: 0 })
  })
})

describe("clampTranslate", () => {
  const base = { baseW: 400, baseH: 200, containerW: 400, containerH: 200 }

  it("clamps translate to half the overflow at scale 2", () => {
    const next = clampTranslate(
      { scale: 2, tx: 500, ty: 500 },
      base.containerW,
      base.containerH,
      base.baseW,
      base.baseH
    )
    expect(next.tx).toBe(200)
    expect(next.ty).toBe(100)
  })
})

function renderZoomPanHarness(opts?: { onZoomChange?: (z: boolean) => void; onScaleChange?: (s: number) => void }) {
  const container = document.createElement("div")
  const img = document.createElement("img")
  Object.defineProperty(container, "clientWidth", { value: 400, configurable: true })
  Object.defineProperty(container, "clientHeight", { value: 200, configurable: true })
  Object.defineProperty(img, "naturalWidth", { value: 800, configurable: true })
  Object.defineProperty(img, "naturalHeight", { value: 400, configurable: true })
  Object.defineProperty(img, "complete", { value: true, configurable: true })
  document.body.appendChild(container)
  container.appendChild(img)

  const result = renderHook(() => {
    const containerRef = useRef<HTMLDivElement | null>(container)
    const contentRef = useRef<HTMLImageElement | null>(img)
    return useZoomPan({ containerRef, contentRef, ...opts })
  })

  return {
    ...result,
    img,
    container,
    cleanup: () => {
      container.remove()
    },
  }
}

describe("useZoomPan (integration)", () => {
  it("zoomIn flips isZoomed and writes a scaled transform onto the image", () => {
    const onZoomChange = vi.fn()
    const harness = renderZoomPanHarness({ onZoomChange })

    act(() => harness.result.current.zoomIn())

    expect(harness.result.current.isZoomed).toBe(true)
    expect(onZoomChange).toHaveBeenCalledWith(true)
    expect(harness.img.style.transform).toContain(`scale(${ZOOM_STEP})`)
    harness.cleanup()
  })

  it("reset returns to identity and re-fires onZoomChange(false)", () => {
    const onZoomChange = vi.fn()
    const harness = renderZoomPanHarness({ onZoomChange })

    act(() => harness.result.current.zoomIn())
    onZoomChange.mockClear()
    act(() => harness.result.current.reset())

    expect(harness.result.current.isZoomed).toBe(false)
    expect(onZoomChange).toHaveBeenCalledWith(false)
    expect(harness.img.style.transform).toContain("scale(1)")
    harness.cleanup()
  })

  it("repeated zoomIn caps at ZOOM_MAX", () => {
    const onScaleChange = vi.fn()
    const harness = renderZoomPanHarness({ onScaleChange })

    for (let i = 0; i < 10; i++) act(() => harness.result.current.zoomIn())

    const lastScale = onScaleChange.mock.calls.at(-1)?.[0]
    expect(lastScale).toBe(ZOOM_MAX)
    harness.cleanup()
  })
})
