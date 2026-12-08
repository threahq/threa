import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from "vitest"
import path from "node:path"
import fs from "node:fs"
import { chunkUrlFromError, isChunkLoadError, runSwRecovery } from "./sw-recovery"

describe("isChunkLoadError", () => {
  it("detects Chromium/Firefox dynamic-import failures", () => {
    const err = new TypeError(
      "Failed to fetch dynamically imported module: https://app.threa.io/assets/workspace-layout-CZWcI4f9.js"
    )
    expect(isChunkLoadError(err)).toBe(true)
  })

  it("does not match unrelated errors", () => {
    expect(isChunkLoadError(new Error("Network request failed"))).toBe(false)
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined"))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
    expect(isChunkLoadError({ message: "Failed to fetch dynamically imported module" })).toBe(false)
  })
})

describe("chunkUrlFromError", () => {
  it("extracts the asset URL from a Chromium/Firefox import failure", () => {
    const err = new TypeError(
      "Failed to fetch dynamically imported module: https://app.threa.io/assets/workspace-layout-D6MDsthX.js"
    )
    expect(chunkUrlFromError(err)).toBe("https://app.threa.io/assets/workspace-layout-D6MDsthX.js")
  })
})

describe("runSwRecovery", () => {
  const originalLocation = window.location

  beforeEach(() => {
    sessionStorage.clear()
    // jsdom's location.reload() throws "Not implemented" — replace it with a spy
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, reload: vi.fn() },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("")))
    )
  })

  afterEach(() => {
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation })
    sessionStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("returns false without reloading once the per-session cap is reached", async () => {
    sessionStorage.setItem("sw-recovery-attempts", "2")
    const result = await runSwRecovery()
    expect(result).toBe(false)
    expect(window.location.reload).not.toHaveBeenCalled()
  })

  it("automatic recovery reloads without touching service workers, caches, or fetch", async () => {
    const getRegistrations = vi.fn(() => Promise.resolve([]))
    const cachesDelete = vi.fn(() => Promise.resolve(true))
    const cachesKeys = vi.fn(() => Promise.resolve(["workbox-precache-v2"]))
    vi.stubGlobal("navigator", { serviceWorker: { getRegistrations } })
    vi.stubGlobal("caches", { keys: cachesKeys, delete: cachesDelete })

    const result = await runSwRecovery()

    expect(result).toBe(true)
    expect(window.location.reload).toHaveBeenCalledOnce()
    expect(getRegistrations).not.toHaveBeenCalled()
    expect(cachesKeys).not.toHaveBeenCalled()
    expect(cachesDelete).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("force-refetches the app shell past the browser HTTP cache", async () => {
    await runSwRecovery({ force: true })
    expect(fetch).toHaveBeenCalledWith("/index.html", { cache: "reload", signal: expect.any(AbortSignal) })
  })

  it("clears CacheStorage before refetching a poisoned chunk", async () => {
    const calls: string[] = []
    vi.stubGlobal("caches", {
      keys: vi.fn(async () => {
        calls.push("keys")
        return ["workbox-precache-v2"]
      }),
      delete: vi.fn(async () => {
        calls.push("delete")
        return true
      }),
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls.push("fetch")
        return new Response("")
      })
    )

    await runSwRecovery({ force: true, bustUrls: ["https://app.threa.io/assets/workspace-layout-D6MDsthX.js"] })

    expect(calls.slice(0, 3)).toEqual(["keys", "delete", "fetch"])
  })
})

describe("CSS watchdog inline script", () => {
  let watchdogScript: string
  let originalLocation: Location
  let originalStyleSheets: StyleSheetList
  let originalSessionStorage: Storage

  beforeAll(() => {
    const html = fs.readFileSync(path.resolve(__dirname, "../../index.html"), "utf-8")
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1].trim())
    watchdogScript = scripts.find((s) => s.includes("sw-recovery-attempts") && s.includes("document.styleSheets")) ?? ""
    if (!watchdogScript) throw new Error("CSS watchdog inline script not found in index.html")
  })

  beforeEach(() => {
    originalLocation = window.location
    originalStyleSheets = document.styleSheets
    originalSessionStorage = window.sessionStorage
    sessionStorage.clear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation })
    Object.defineProperty(document, "styleSheets", { configurable: true, value: originalStyleSheets })
    Object.defineProperty(window, "sessionStorage", { configurable: true, value: originalSessionStorage })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  function execWatchdog({
    styleSheets = [] as unknown as StyleSheetList,
    resources = [{ initiatorType: "link", name: "/assets/index-AbC123.css", responseEnd: 1000 }],
    sessionStorage: sessionStorageOverride,
    serviceWorker = { getRegistrations: vi.fn(() => Promise.resolve([])) },
    caches = { keys: vi.fn(() => Promise.resolve([])), delete: vi.fn(() => Promise.resolve(true)) },
    fetch = vi.fn(() => Promise.resolve(new Response(""))),
  }: {
    styleSheets?: StyleSheetList
    resources?: Array<{ initiatorType: string; name: string; responseEnd: number }>
    sessionStorage?: Storage
    serviceWorker?: { getRegistrations: ReturnType<typeof vi.fn> }
    caches?: { keys: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> }
    fetch?: ReturnType<typeof vi.fn>
  } = {}) {
    const reload = vi.fn()
    Object.defineProperty(window, "location", { configurable: true, value: { ...originalLocation, reload } })
    Object.defineProperty(document, "styleSheets", { configurable: true, value: styleSheets })
    vi.spyOn(performance, "getEntriesByType").mockReturnValue(resources as unknown as PerformanceEntryList)
    if (sessionStorageOverride) {
      Object.defineProperty(window, "sessionStorage", { configurable: true, value: sessionStorageOverride })
    }
    vi.stubGlobal("navigator", { serviceWorker })
    vi.stubGlobal("caches", caches)
    vi.stubGlobal("fetch", fetch)

    const run = new Function(watchdogScript)
    run()

    return {
      reload,
      advance: (ms: number) => vi.advanceTimersByTime(ms),
      getRegistrations: serviceWorker.getRegistrations,
      cachesKeys: caches.keys,
      cachesDelete: caches.delete,
      fetch,
    }
  }

  it("reloads when styles are missing and a CSS request has completed", () => {
    const { reload, advance } = execWatchdog()
    advance(3000)
    expect(reload).toHaveBeenCalledOnce()
    expect(sessionStorage.getItem("sw-recovery-attempts")).toBe("1")
    expect(sessionStorage.getItem("sw-recovery-last")).not.toBeNull()
  })

  it("waits for in-flight CSS before deciding to reload", () => {
    const getEntriesSpy = vi.spyOn(performance, "getEntriesByType")
    getEntriesSpy
      .mockReturnValueOnce([] as unknown as PerformanceEntryList)
      .mockReturnValueOnce([
        { initiatorType: "link", name: "/assets/index-AbC123.css", responseEnd: 1000 },
      ] as unknown as PerformanceEntryList)
    const { reload, advance } = execWatchdog({ resources: [] })

    advance(3000)
    expect(reload).not.toHaveBeenCalled()
    advance(3000)
    expect(reload).toHaveBeenCalledOnce()
  })

  it("does not reload when styles loaded", () => {
    const styleSheets = [{ cssRules: [{ length: 1 }] }] as unknown as StyleSheetList
    const { reload, advance } = execWatchdog({ styleSheets, resources: [] })
    advance(3000)
    expect(reload).not.toHaveBeenCalled()
  })

  it("stops at the shared attempt cap", () => {
    sessionStorage.setItem("sw-recovery-attempts", "2")
    const { reload, advance } = execWatchdog()
    advance(3000)
    expect(reload).not.toHaveBeenCalled()
  })
})
