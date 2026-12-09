import * as React from "react"
import type { Location, NavigationType, createMemoryRouter } from "react-router-dom"

type DataRouter = ReturnType<typeof createMemoryRouter>

interface HistoryBackCloseProps {
  open: boolean
  onClose: () => void
}

export interface HistoryEntryProp {
  historyEntry?: boolean
}

interface OverlayEntry {
  close: () => void
}

class OverlayHistoryCoordinator {
  private stack: OverlayEntry[] = []
  private inFlight: "push" | "pop" | null = null
  private reconcileScheduled = false
  private entries: { key: string; live: boolean; replaced: boolean }[] = []
  private lastKey: string | null = null
  private afterHistory: (() => void)[] = []
  private router: DataRouter | null = null
  private unsubscribe: (() => void) | null = null

  attachRouter(router: DataRouter): void {
    if (this.router === router) return
    this.unsubscribe?.()
    this.router = router
    this.lastKey = router.state.location.key
    this.unsubscribe = router.subscribe((state) => this.handleLocation(state.location, state.historyAction))
  }

  register(entry: OverlayEntry): void {
    this.stack.push(entry)
    this.scheduleReconcile()
  }

  unregister(entry: OverlayEntry): void {
    const index = this.stack.indexOf(entry)
    if (index !== -1) this.stack.splice(index, 1)
    this.scheduleReconcile()
  }

  runAfterSettled(callback: () => void): void {
    if (!this.router) {
      callback()
      return
    }
    this.afterHistory.push(callback)
    this.scheduleReconcile()
  }

  private get top() {
    return this.entries[this.entries.length - 1]
  }

  handleLocation(location: Location, navigationType: NavigationType): void {
    if (location.key === this.lastKey) return
    const leftKey = this.lastKey
    this.lastKey = location.key
    const settledOp = this.inFlight
    this.inFlight = null
    const top = this.top
    if (top) top.replaced = false

    if (settledOp === "push") {
      this.entries.push({ key: location.key, live: true, replaced: false })
    } else if (settledOp === "pop") {
      this.entries.pop()
    } else if (top && leftKey === top.key) {
      if (navigationType === "POP") {
        this.entries.pop()
        if (top.live) this.stack.pop()?.close()
      } else if (navigationType === "REPLACE") {
        top.key = location.key
        top.replaced = true
      }
    }

    this.scheduleReconcile()
  }

  private scheduleReconcile(): void {
    if (this.reconcileScheduled) return
    this.reconcileScheduled = true
    queueMicrotask(() => {
      this.reconcileScheduled = false
      this.reconcile()
    })
  }

  private reconcile(): void {
    const router = this.router
    if (!router || this.inFlight) return
    if (router.state.navigation.state !== "idle") return
    const location = router.state.location
    const want = this.stack.length
    const live = this.entries.filter((entry) => entry.live).length
    const top = this.top
    const onTop = top !== undefined && location.key === top.key
    if (want > live) {
      this.inFlight = "push"
      void router.navigate(
        { pathname: location.pathname, search: location.search, hash: location.hash },
        { state: location.state, preventScrollReset: true }
      )
    } else if (want < live && onTop && top.replaced) {
      this.entries.pop()
      this.scheduleReconcile()
    } else if (onTop && (want < live || !top.live)) {
      this.inFlight = "pop"
      void router.navigate(-1)
    } else if (want < live) {
      for (let i = this.entries.length - 1; i >= 0; i--) {
        if (this.entries[i]!.live) {
          this.entries[i]!.live = false
          break
        }
      }
      this.scheduleReconcile()
    } else {
      for (const callback of this.afterHistory.splice(0)) callback()
    }
  }

  resetForTests(): void {
    this.afterHistory = []
    this.stack = []
    this.inFlight = null
    this.entries = []
    this.lastKey = null
    this.unsubscribe?.()
    this.unsubscribe = null
    this.router = null
  }
}

const coordinator = new OverlayHistoryCoordinator()

export function attachOverlayHistoryRouter(router: DataRouter): void {
  coordinator.attachRouter(router)
}

export function afterOverlayHistory(callback: () => void): void {
  coordinator.runAfterSettled(callback)
}

export function __resetOverlayHistoryForTests(): void {
  coordinator.resetForTests()
}

export function HistoryBackClose({ open, onClose }: HistoryBackCloseProps) {
  const onCloseRef = React.useRef(onClose)
  onCloseRef.current = onClose

  React.useEffect(() => {
    if (!open) return
    const entry: OverlayEntry = { close: () => onCloseRef.current() }
    coordinator.register(entry)
    return () => coordinator.unregister(entry)
  }, [open])

  return null
}
