import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { type CSSProperties } from "react"
import { render } from "@testing-library/react"
import { useComposerHeightPublish } from "./use-composer-height-publish"

type ResizeCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void

function installManualResizeObserver(): {
  fire: (blockSize: number) => void
  observed: Element[]
  restore: () => void
} {
  let lastCallback: ResizeCallback | null = null
  const observed: Element[] = []
  const original = global.ResizeObserver
  class ManualResizeObserver {
    constructor(cb: ResizeCallback) {
      lastCallback = cb
    }
    observe(target: Element) {
      observed.push(target)
    }
    unobserve() {}
    disconnect() {}
  }
  global.ResizeObserver = ManualResizeObserver as unknown as typeof ResizeObserver
  return {
    fire: (blockSize: number) =>
      lastCallback?.(
        [{ borderBoxSize: [{ blockSize, inlineSize: 0 }] }] as unknown as ResizeObserverEntry[],
        {} as ResizeObserver
      ),
    observed,
    restore: () => {
      global.ResizeObserver = original
    },
  }
}

// The hook seeds its baseline from getBoundingClientRect on mount; pin it so
// the initial measure is a known, stable height (jsdom returns 0 otherwise).
function pinInitialHeight(px: number): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { height: px, width: 0, top: 0, left: 0, right: 0, bottom: px, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  }
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original
  }
}

function Harness({
  onHeightChange,
  active = true,
  zoneHeight,
  replaceNode = false,
}: {
  onHeightChange: (px: number) => void
  active?: boolean
  /** Pre-existing `--composer-height` on the zone, simulating the first-paint value. */
  zoneHeight?: string
  replaceNode?: boolean
}) {
  const ref = useComposerHeightPublish({ active, onHeightChange })
  const composer = <div ref={ref}>composer</div>
  return (
    <div
      data-editor-zone="main"
      style={zoneHeight ? ({ "--composer-height": zoneHeight } as CSSProperties) : undefined}
    >
      {replaceNode ? <section>{composer}</section> : composer}
    </div>
  )
}

function rootHeight(): string {
  return document.documentElement.style.getPropertyValue("--composer-height")
}

describe("useComposerHeightPublish", () => {
  let restoreRect: () => void

  beforeEach(() => {
    restoreRect = pinInitialHeight(80)
    document.documentElement.style.removeProperty("--composer-height")
  })

  afterEach(() => {
    restoreRect()
    document.documentElement.style.removeProperty("--composer-height")
  })

  it("publishes the measured height as --composer-height on the editor zone", () => {
    const ro = installManualResizeObserver()
    try {
      const { container } = render(<Harness onHeightChange={() => {}} />)
      const zone = container.querySelector<HTMLElement>("[data-editor-zone]")!
      expect(zone.style.getPropertyValue("--composer-height")).toBe("80px")

      ro.fire(132)
      expect(zone.style.getPropertyValue("--composer-height")).toBe("132px")
    } finally {
      ro.restore()
    }
  })

  it("fires on the initial measure when the persisted footer height was wrong", () => {
    const ro = installManualResizeObserver()
    try {
      const onHeightChange = vi.fn()
      // Footer first painted at 120px (stale persisted value), but the actual
      // composer measures 80px: the spacer will shrink after mount, so the
      // virtualized list must re-anchor (last message would otherwise park too
      // high). The same drift the other direction hides the last message.
      // This fires from a layout effect (pre-paint), flagged `initial: true` so
      // the timeline corrects it synchronously instead of debouncing.
      render(<Harness onHeightChange={onHeightChange} zoneHeight="120px" />)
      expect(onHeightChange).toHaveBeenCalledTimes(1)
      expect(onHeightChange).toHaveBeenLastCalledWith(80, { initial: true })
    } finally {
      ro.restore()
    }
  })

  it("does not overwrite a valid first-paint height with a transient zero measurement", () => {
    restoreRect()
    restoreRect = pinInitialHeight(0)
    const ro = installManualResizeObserver()
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0)
      return 1
    })
    try {
      const onHeightChange = vi.fn()
      const { container } = render(<Harness onHeightChange={onHeightChange} zoneHeight="80px" />)
      const zone = container.querySelector<HTMLElement>("[data-editor-zone]")!

      expect(zone.style.getPropertyValue("--composer-height")).toBe("80px")
      expect(onHeightChange).not.toHaveBeenCalled()

      ro.fire(96)
      expect(zone.style.getPropertyValue("--composer-height")).toBe("96px")
      expect(onHeightChange).toHaveBeenCalledWith(96, { initial: true })
    } finally {
      raf.mockRestore()
      ro.restore()
    }
  })

  it("mirrors the live height onto :root, replacing the boot approximation", () => {
    const ro = installManualResizeObserver()
    try {
      // What `applyPersistedComposerHeight` leaves at boot: a previous session's
      // long draft. Surfaces outside every editor zone (the call dock's chips,
      // the incoming ring) read this, so it must not survive the first measure.
      document.documentElement.style.setProperty("--composer-height", "350px")
      render(<Harness onHeightChange={() => {}} />)
      expect(rootHeight()).toBe("80px")

      ro.fire(132)
      expect(rootHeight()).toBe("132px")
    } finally {
      ro.restore()
    }
  })
})
