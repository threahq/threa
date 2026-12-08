import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AppUpdateApplyFailureReport,
  AppUpdateController,
  AppUpdateLifecycle,
  APP_UPDATE_APPLY_TIMEOUT_MS,
  APP_UPDATE_HARD_RELOAD_CONFIRM_TIMEOUT_MS,
  APP_UPDATE_RELOAD_CONFIRM_TIMEOUT_MS,
} from "./app-update"
import { SW_MSG_APPLY_UPDATE, SW_MSG_QUERY_STATUS, SW_MSG_STATUS_REPLY } from "./sw-messages"

class FakeMessagePort extends EventTarget {
  other: FakeMessagePort | undefined
  private _onmessage: ((event: MessageEvent) => void) | null = null

  get onmessage(): ((event: MessageEvent) => void) | null {
    return this._onmessage
  }

  set onmessage(handler: ((event: MessageEvent) => void) | null) {
    if (this._onmessage) this.removeEventListener("message", this._onmessage as EventListener)
    this._onmessage = handler
    if (handler) this.addEventListener("message", handler as EventListener)
  }

  postMessage(data: unknown) {
    this.other?.dispatchEvent(new MessageEvent("message", { data }))
  }

  start() {}
  close() {}
}

class FakeMessageChannel {
  port1 = new FakeMessagePort()
  port2 = new FakeMessagePort()
  constructor() {
    this.port1.other = this.port2
    this.port2.other = this.port1
  }
}

class FakeWorker extends EventTarget {
  state: ServiceWorkerState
  scriptURL = "/sw.js"
  onStatus: () => { version: string; buildId: string; ready: boolean }
  onApply?: () => void

  constructor(state: ServiceWorkerState, onStatus: () => { version: string; buildId: string; ready: boolean }) {
    super()
    this.state = state
    this.onStatus = onStatus
  }

  postMessage(data: unknown, transfer?: Transferable[]) {
    const message = data as { type?: string; buildId?: string }
    if (message.type === SW_MSG_QUERY_STATUS) {
      const port = transfer?.[0] as FakeMessagePort | undefined
      const status = this.onStatus()
      queueMicrotask(() => port?.postMessage({ type: SW_MSG_STATUS_REPLY, ...status }))
    }
    if (message.type === SW_MSG_APPLY_UPDATE) {
      this.onApply?.()
    }
  }
}

class FakeServiceWorkerContainer extends EventTarget {
  controller: FakeWorker | null = null
  getRegistration: ReturnType<typeof vi.fn>
  ready: Promise<unknown>

  constructor(registration: FakeServiceWorkerRegistration) {
    super()
    this.getRegistration = vi.fn(async () => registration)
    this.ready = Promise.resolve(registration)
  }
}

class FakeServiceWorkerRegistration extends EventTarget {
  installing: FakeWorker | null = null
  waiting: FakeWorker | null = null
  active: FakeWorker | null = null
  update = vi.fn(async () => {})
}

function createTestLifecycle(): AppUpdateLifecycle {
  const callbacks = {
    online: new Set<() => void>(),
    visible: new Set<() => void>(),
    pageshow: new Set<(event: PageTransitionEvent) => void>(),
  }
  return {
    onOnline: (cb) => {
      callbacks.online.add(cb)
      return () => callbacks.online.delete(cb)
    },
    onVisible: (cb) => {
      callbacks.visible.add(cb)
      return () => callbacks.visible.delete(cb)
    },
    onPageshow: (cb) => {
      callbacks.pageshow.add(cb)
      return () => callbacks.pageshow.delete(cb)
    },
  }
}

describe("AppUpdateController", () => {
  let container: FakeServiceWorkerContainer
  let registration: FakeServiceWorkerRegistration
  let lifecycle: ReturnType<typeof createTestLifecycle>
  let reload: () => void
  let hardReload: ReturnType<typeof vi.fn<() => Promise<unknown>>>
  let reportApplyFailure: ReturnType<typeof vi.fn<(report: AppUpdateApplyFailureReport) => void>>
  let controller: AppUpdateController

  beforeEach(() => {
    vi.stubGlobal("MessageChannel", FakeMessageChannel)
    registration = new FakeServiceWorkerRegistration()
    container = new FakeServiceWorkerContainer(registration)
    lifecycle = createTestLifecycle()
    reload = vi.fn() as () => void
    hardReload = vi.fn(async () => {})
    reportApplyFailure = vi.fn()
  })

  afterEach(() => {
    controller?.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function makeController(opts?: {
    isDev?: boolean
    buildInfo?: { version: string; buildId: string }
    fetchLatestVersion?: () => Promise<string | null>
  }) {
    controller = new AppUpdateController({
      serviceWorker: container as unknown as ServiceWorkerContainer,
      fetchLatestVersion: opts?.fetchLatestVersion ?? (async () => null),
      buildInfo: opts?.buildInfo ?? { version: "A", buildId: "A" },
      isDev: opts?.isDev ?? false,
      pollIntervalMs: 300_000,
      lifecycle,
      reload,
      hardReload,
      reportApplyFailure,
    })
    return controller
  }

  function stateSnapshot() {
    return { ...controller.getState() }
  }

  it("should retarget retry when a newer worker replaces the accepted build", async () => {
    vi.useFakeTimers()
    const active = new FakeWorker("activated", () => ({ version: "A", buildId: "A", ready: true }))
    const b = new FakeWorker("installed", () => ({ version: "B", buildId: "B", ready: true }))
    const c = new FakeWorker("installing", () => ({ version: "C", buildId: "C", ready: true }))
    registration.active = container.controller = active
    registration.waiting = b
    makeController()
    await controller.start()
    const applying = controller.apply()
    registration.installing = c
    registration.dispatchEvent(new Event("updatefound"))
    b.state = "redundant"
    c.state = "installed"
    registration.waiting = c
    registration.installing = null
    c.dispatchEvent(new Event("statechange"))
    await applying
    expect(stateSnapshot()).toMatchObject({
      phase: "failed",
      failure: "activation-failed",
      readyBuildId: "C",
      readyVersion: "C",
    })

    c.onApply = () => {
      c.state = "activated"
      registration.waiting = null
      registration.active = container.controller = c
      container.dispatchEvent(new Event("controllerchange"))
    }
    const retry = controller.apply()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reload).toHaveBeenCalledOnce()
    expect(stateSnapshot().phase).toBe("applying")
    await vi.advanceTimersByTimeAsync(APP_UPDATE_RELOAD_CONFIRM_TIMEOUT_MS)
    await retry
  })

  it("should retarget instead of resetting when a newer build is waiting and the server answers", async () => {
    vi.useFakeTimers()
    const active = new FakeWorker("activated", () => ({ version: "A", buildId: "A", ready: true }))
    const b = new FakeWorker("installed", () => ({ version: "B", buildId: "B", ready: true }))
    const c = new FakeWorker("installing", () => ({ version: "C", buildId: "C", ready: true }))
    registration.active = container.controller = active
    registration.waiting = b
    makeController({ fetchLatestVersion: async () => "C" })
    await controller.start()
    const applying = controller.apply()
    registration.installing = c
    registration.dispatchEvent(new Event("updatefound"))
    b.state = "redundant"
    c.state = "installed"
    registration.waiting = c
    registration.installing = null
    c.dispatchEvent(new Event("statechange"))
    await applying
    expect(hardReload).not.toHaveBeenCalled()
    expect(stateSnapshot()).toMatchObject({ phase: "failed", failure: "activation-failed", readyBuildId: "C" })
    expect(reportApplyFailure.mock.calls.map(([report]) => report.recovery)).toEqual(["retarget"])
  })

  it("adopts a waiting worker and reports ready", async () => {
    const worker = new FakeWorker("installed", () => ({
      version: "B",
      buildId: "B",
      ready: true,
    }))
    registration.waiting = worker
    makeController()
    await controller.start()
    expect(stateSnapshot().phase).toBe("ready")
    expect(stateSnapshot().readyVersion).toBe("B")
    expect(stateSnapshot().readyBuildId).toBe("B")
  })

  it("check triggers update and reports ready when a worker is waiting", async () => {
    const worker = new FakeWorker("installed", () => ({
      version: "B",
      buildId: "B",
      ready: true,
    }))
    registration.waiting = worker
    makeController()
    await controller.start()
    await controller.check()
    expect(registration.update).toHaveBeenCalled()
    expect(stateSnapshot().phase).toBe("ready")
  })

  it("check reports current only once the server probe confirms this build is latest", async () => {
    const worker = new FakeWorker("activated", () => ({
      version: "A",
      buildId: "A",
      ready: true,
    }))
    container.controller = worker
    registration.active = worker
    makeController()
    await controller.start()
    // start() alone must not claim "current" from local worker identity
    // alone — that's true even before any server probe has ever run.
    expect(stateSnapshot().phase).not.toBe("current")
    ;(controller as unknown as { deps: { fetchLatestVersion: () => Promise<string | null> } }).deps.fetchLatestVersion =
      async () => "A"
    await controller.check()
    expect(stateSnapshot().phase).toBe("current")
  })

  it("does not report current when the active worker matches the running build but the server probe disagrees or fails", async () => {
    const worker = new FakeWorker("activated", () => ({
      version: "A",
      buildId: "A",
      ready: true,
    }))
    container.controller = worker
    registration.active = worker
    makeController()
    await controller.start()

    // Server reports a newer version we haven't downloaded — must not claim
    // "current" just because our own controller matches our own build.
    ;(controller as unknown as { deps: { fetchLatestVersion: () => Promise<string | null> } }).deps.fetchLatestVersion =
      async () => "C"
    await controller.check()
    expect(stateSnapshot().phase).not.toBe("current")

    // Probe failure (null) is equally not proof of "current".
    ;(controller as unknown as { deps: { fetchLatestVersion: () => Promise<string | null> } }).deps.fetchLatestVersion =
      async () => null
    await controller.check()
    expect(stateSnapshot().phase).not.toBe("current")
  })

  it("check reports unavailable when no service worker registration exists", async () => {
    container.getRegistration = vi.fn(async () => null)
    container.ready = Promise.resolve(null)
    makeController()
    await controller.start()
    await controller.check()
    expect(stateSnapshot().phase).toBe("unavailable")
  })

  it("apply messages the waiting worker, reloads on controllerchange, times out (not forever) if navigation never confirms, and can retry", async () => {
    vi.useFakeTimers()
    const worker = new FakeWorker("installed", () => ({
      version: "B",
      buildId: "B",
      ready: true,
    }))
    worker.onApply = () => {
      worker.state = "activated"
      registration.active = worker
      registration.waiting = null
      container.controller = worker
      container.dispatchEvent(new Event("controllerchange"))
    }
    registration.waiting = worker
    makeController()
    await controller.start()
    await controller.check()

    const applyPromise = controller.apply()
    expect(stateSnapshot().phase).toBe("applying")

    // The fake reload() never actually navigates, so apply() must not stay
    // pending (or "applying") forever — the bounded confirm timeout has to
    // fire and reset the guard.
    await vi.advanceTimersByTimeAsync(APP_UPDATE_RELOAD_CONFIRM_TIMEOUT_MS + 100)
    await applyPromise
    expect(reload).toHaveBeenCalledOnce()
    expect(stateSnapshot().phase).toBe("failed")
    expect(stateSnapshot().failure).toBe("activation-timeout")

    const retryPromise = controller.apply()
    await vi.advanceTimersByTimeAsync(APP_UPDATE_RELOAD_CONFIRM_TIMEOUT_MS + 100)
    await retryPromise
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it("apply fails when the waiting worker never activates", async () => {
    vi.useFakeTimers()
    const worker = new FakeWorker("installed", () => ({
      version: "B",
      buildId: "B",
      ready: true,
    }))
    registration.waiting = worker
    makeController()
    await controller.start()
    await controller.check()
    const promise = controller.apply()
    await vi.advanceTimersByTimeAsync(APP_UPDATE_APPLY_TIMEOUT_MS + 500)
    await promise
    expect(stateSnapshot().phase).toBe("failed")
    expect(stateSnapshot().failure).toBe("activation-timeout")
    expect(reload).not.toHaveBeenCalled()
    // Offline, a reset would leave nothing to boot from: the running build stays.
    expect(hardReload).not.toHaveBeenCalled()
    expect(reportApplyFailure.mock.calls).toEqual([
      [{ failure: "activation-timeout", stage: "activation-wait", workerState: "installed", recovery: "none" }],
    ])
  })

  it("apply falls back to a hard reload when the worker never activates and the server answers", async () => {
    vi.useFakeTimers()
    // A reset that never gets as far as navigating must still end the apply.
    hardReload.mockImplementation(() => new Promise(() => {}))
    const worker = new FakeWorker("installed", () => ({ version: "B", buildId: "B", ready: true }))
    registration.waiting = worker
    makeController({ fetchLatestVersion: async () => "B" })
    await controller.start()
    await controller.check()
    const promise = controller.apply()
    await vi.advanceTimersByTimeAsync(APP_UPDATE_APPLY_TIMEOUT_MS + 500)
    expect(hardReload).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()
    expect(stateSnapshot().phase).toBe("applying")

    await vi.advanceTimersByTimeAsync(APP_UPDATE_HARD_RELOAD_CONFIRM_TIMEOUT_MS)
    await promise
    // The worker is gone by now, so the build the user asked for stays offered for a retry.
    expect(stateSnapshot()).toMatchObject({ phase: "failed", failure: "activation-timeout", readyBuildId: "B" })
    expect(reportApplyFailure.mock.calls).toEqual([
      [{ failure: "activation-timeout", stage: "activation-wait", workerState: "installed", recovery: "hard-reload" }],
      [{ failure: "activation-timeout", stage: "reload-unconfirmed", workerState: "none", recovery: "hard-reload" }],
    ])
  })

  it("apply fails as activation-failed when the target worker becomes redundant", async () => {
    vi.useFakeTimers()
    const worker = new FakeWorker("installed", () => ({ version: "B", buildId: "B", ready: true }))
    registration.waiting = worker
    makeController()
    await controller.start()
    await controller.check()
    const promise = controller.apply()
    await vi.advanceTimersByTimeAsync(1000)
    worker.state = "redundant"
    registration.waiting = null
    await vi.advanceTimersByTimeAsync(1000)
    await promise
    expect(stateSnapshot()).toMatchObject({ phase: "failed", failure: "activation-failed" })
    expect(reload).not.toHaveBeenCalled()
  })

  it("apply is single-flight while a reload is in progress", async () => {
    vi.useFakeTimers()
    const worker = new FakeWorker("installed", () => ({
      version: "B",
      buildId: "B",
      ready: true,
    }))
    registration.waiting = worker
    makeController()
    await controller.start()
    await controller.check()
    // Guard is keyed on the in-flight operation itself (applyPromise), not on
    // the mutable target+phase pair, so both calls share the same attempt.
    const a = controller.apply()
    const b = controller.apply()
    expect(stateSnapshot().phase).toBe("applying")
    worker.onApply = () => {
      worker.state = "activated"
      registration.active = worker
      registration.waiting = null
      container.controller = worker
      container.dispatchEvent(new Event("controllerchange"))
    }
    await vi.advanceTimersByTimeAsync(APP_UPDATE_RELOAD_CONFIRM_TIMEOUT_MS + 100)
    await a
    await b
    expect(reload).toHaveBeenCalledOnce()
  })

  it("observes a controllerchange from another tab and reports ready", async () => {
    const active = new FakeWorker("activated", () => ({
      version: "B",
      buildId: "B",
      ready: true,
    }))
    makeController({ buildInfo: { version: "A", buildId: "A" } })
    await controller.start()
    container.controller = active
    registration.active = active
    container.dispatchEvent(new Event("controllerchange"))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(stateSnapshot().phase).toBe("ready")
    expect(stateSnapshot().readyBuildId).toBe("B")
  })

  it("emits check-failed when update() rejects and no ready worker is present", async () => {
    registration.update = vi.fn(async () => {
      throw new Error("network")
    })
    makeController()
    await controller.start()
    await controller.check()
    expect(stateSnapshot().phase).toBe("unavailable")
    expect(stateSnapshot().failure).toBe("check-failed")
  })

  it("emits download-failed when an installing worker becomes redundant", async () => {
    const worker = new FakeWorker("installing", () => ({
      version: "B",
      buildId: "B",
      ready: false,
    }))
    registration.installing = worker
    makeController()
    const promise = controller.start()
    worker.state = "redundant"
    worker.dispatchEvent(new Event("statechange"))
    await promise
    expect(stateSnapshot().phase).toBe("failed")
    expect(stateSnapshot().failure).toBe("download-failed")
  })

  it("reports ready from an already-active newer worker during check", async () => {
    const worker = new FakeWorker("activated", () => ({
      version: "B",
      buildId: "B",
      ready: true,
    }))
    container.controller = worker
    registration.active = worker
    makeController({ buildInfo: { version: "A", buildId: "A" } })
    await controller.start()
    await controller.check()
    expect(stateSnapshot().phase).toBe("ready")
    expect(stateSnapshot().readyBuildId).toBe("B")
  })

  it("dismissedBuildId defaults to null and dismissNotice pins the passed id", async () => {
    makeController()
    expect(stateSnapshot().dismissedBuildId).toBeNull()
    await controller.start()
    controller.dismissNotice("B@123")
    expect(stateSnapshot().dismissedBuildId).toBe("B@123")
  })

  it("startup drives a real update check without waiting for the poll interval", async () => {
    vi.useFakeTimers()
    makeController()
    await controller.start()
    expect(registration.update).not.toHaveBeenCalled()
    // Far short of the 5-minute poll interval.
    await vi.advanceTimersByTimeAsync(0)
    expect(registration.update).toHaveBeenCalled()
  })
})
