import { act } from "@testing-library/react"
import { vi } from "vitest"

export function fakeElementSizes() {
  const callbacks = new Map<Element, ResizeObserverCallback>()
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        callbacks.set(target, this.callback)
      }
      unobserve(target: Element) {
        callbacks.delete(target)
      }
      disconnect() {}
    }
  )
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body)

  const measure = (target: Element, height: number) => {
    const callback = callbacks.get(target)
    if (!callback) throw new Error("Nothing observes the size of this element")
    callback([{ target, contentRect: { height } } as unknown as ResizeObserverEntry], {} as ResizeObserver)
  }
  const settle = async (scroller: HTMLElement, rowPx: number) => {
    for (let pass = 0; pass < 3; pass++) {
      await act(async () => {
        for (const target of [...callbacks.keys()])
          if (target !== scroller && callbacks.has(target)) measure(target, rowPx)
      })
      await act(async () => void scroller.dispatchEvent(new Event("scroll")))
    }
  }
  return { measure, settle }
}
