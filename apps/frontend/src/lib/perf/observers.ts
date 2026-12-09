import { NO_CAPTURE, type PerfCaptureLike } from "./capture"
import { startStorageProbe } from "./storage-probe"

const FRAME_GAP_THRESHOLD_MS = 25

export function startObservers(capture: PerfCaptureLike): () => void {
  if (capture === NO_CAPTURE) return () => {}
  if (typeof window === "undefined") return () => {}

  const observers: PerformanceObserver[] = []

  if (typeof PerformanceObserver === "function") {
    const observe = (type: string, mark: "observer.longTask" | "observer.eventDuration") => {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) capture.mark(mark, entry.duration)
        })
        observer.observe({ type, durationThreshold: 16 } as PerformanceObserverInit)
        observers.push(observer)
      } catch {}
    }
    observe("longtask", "observer.longTask")
    observe("event", "observer.eventDuration")
  }

  let frameHandle: number | null = null
  let lastFrameAt: number | null = null

  const onVisibility = () => {
    lastFrameAt = null
  }

  if (typeof requestAnimationFrame === "function") {
    const tick = (timestamp: number) => {
      if (typeof document !== "undefined" && document.hidden) {
        lastFrameAt = null
      } else {
        if (lastFrameAt !== null) {
          const gap = timestamp - lastFrameAt
          if (gap >= FRAME_GAP_THRESHOLD_MS) capture.mark("observer.frameGap", gap)
        }
        lastFrameAt = timestamp
      }
      frameHandle = requestAnimationFrame(tick)
    }
    frameHandle = requestAnimationFrame(tick)
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility)
  }

  const stopStorageProbe = startStorageProbe(capture)

  return () => {
    stopStorageProbe()
    for (const observer of observers) observer.disconnect()
    observers.length = 0
    if (frameHandle !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameHandle)
    frameHandle = null
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility)
  }
}
