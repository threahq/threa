import "fake-indexeddb/auto"
import "@testing-library/jest-dom/vitest"
import { IDBFactory } from "fake-indexeddb"
import Dexie from "dexie"
import { cleanup } from "@testing-library/react"
import { onlineManager } from "@tanstack/react-query"
import { afterAll, afterEach, beforeEach, vi } from "vitest"
import { setAssertedAccount } from "@/api/account-assertion"
import { setActiveDb, ThreaDatabase } from "@/db/database"
import { resetStorageDiagnosticsForTests } from "@/db/sqlite-mirror/storage-diagnostics"
import { setStorageAccount } from "@/lib/account-storage"
import { setEmojiSheetStatusForTests } from "@/lib/emoji-sheets"
import { __resetCollapseCacheForTests } from "@/lib/markdown/collapse-cache"

export const TEST_STORAGE_ACCOUNT = "user_test_owner"

if (typeof globalThis.localStorage === "undefined" || typeof globalThis.localStorage.clear !== "function") {
  const store = new Map<string, string>()
  const storage: Storage = {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (key) => (store.has(key) ? store.get(key)! : null),
    key: (index) => [...store.keys()][index] ?? null,
    removeItem: (key) => void store.delete(key),
    setItem: (key, value) => void store.set(String(key), String(value)),
  }
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true })
}

beforeEach(() => {
  setEmojiSheetStatusForTests("ready")
  setStorageAccount(TEST_STORAGE_ACCOUNT)
  __resetCollapseCacheForTests()
  resetStorageDiagnosticsForTests()
})

if (typeof globalThis.BroadcastChannel === "undefined") {
  const registry = new Map<string, Set<TestBroadcastChannel>>()

  class TestBroadcastChannel {
    readonly name: string
    onmessage: ((ev: MessageEvent) => void) | null = null
    private closed = false

    constructor(name: string) {
      this.name = name
      let peers = registry.get(name)
      if (!peers) {
        peers = new Set()
        registry.set(name, peers)
      }
      peers.add(this)
    }

    postMessage(data: unknown): void {
      if (this.closed) return
      const peers = registry.get(this.name)
      if (!peers) return
      for (const peer of peers) {
        if (peer === this || peer.closed) continue
        queueMicrotask(() => {
          if (!peer.closed) peer.onmessage?.({ data } as MessageEvent)
        })
      }
    }

    close(): void {
      this.closed = true
      registry.get(this.name)?.delete(this)
    }

    addEventListener(): void {}
    removeEventListener(): void {}
    dispatchEvent(): boolean {
      return false
    }
  }

  globalThis.BroadcastChannel = TestBroadcastChannel as unknown as typeof BroadcastChannel
}

Blob.prototype.stream ??= function (this: Blob) {
  return new ReadableStream({
    start: async (controller) => {
      controller.enqueue(new Uint8Array(await this.arrayBuffer()))
      controller.close()
    },
  })
}

Element.prototype.scrollIntoView = () => {}

Element.prototype.hasPointerCapture ??= () => false
Element.prototype.setPointerCapture ??= () => {}
Element.prototype.releasePointerCapture ??= () => {}

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
})

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

if (typeof Range !== "undefined") {
  // @ts-expect-error - polyfill for jsdom
  Range.prototype.getClientRects = function () {
    return {
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }
  }
  Range.prototype.getBoundingClientRect = function () {
    return {
      top: 0,
      left: 0,
      bottom: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }
  }
}

if (!Element.prototype.getClientRects) {
  // @ts-expect-error - polyfill for jsdom
  Element.prototype.getClientRects = function () {
    return {
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }
  }
}

if (!document.elementFromPoint) {
  document.elementFromPoint = () => null
}

vi.restoreAllMocks()
vi.unstubAllGlobals()
vi.unstubAllEnvs()
vi.useRealTimers()
cleanup()
restoreGlobalProperties()
for (const name of document.documentElement.getAttributeNames()) document.documentElement.removeAttribute(name)
document.body.removeAttribute("style")
document.title = ""
localStorage.clear()
sessionStorage.clear()
onlineManager.setOnline(true)
setAssertedAccount(null)
const { flushModuleStoreCaches } = await import("@/auth/account-scope")
flushModuleStoreCaches()
Dexie.disableBfCache = true
globalThis.indexedDB = new IDBFactory()
Dexie.dependencies.indexedDB = globalThis.indexedDB
setActiveDb(new ThreaDatabase("threa"))
afterEach(() => {
  cleanup()
  flushModuleStoreCaches()
})

const TIPTAP_DESTROY_DELAY_MS = 1
const realSetTimeout = globalThis.setTimeout
afterAll(() => new Promise<void>((resolve) => realSetTimeout(resolve, TIPTAP_DESTROY_DELAY_MS + 1)))

function restoreGlobalProperties(): void {
  const windowKeys = [
    "AudioContext",
    "AudioWorkletNode",
    "Date",
    "Notification",
    "PublicKeyCredential",
    "cancelAnimationFrame",
    "cancelIdleCallback",
    "clearImmediate",
    "clearInterval",
    "clearTimeout",
    "fetch",
    "innerHeight",
    "innerWidth",
    "location",
    "orientation",
    "performance",
    "queueMicrotask",
    "requestAnimationFrame",
    "requestIdleCallback",
    "sessionStorage",
    "setImmediate",
    "setInterval",
    "setTimeout",
    "visualViewport",
  ]
  const targets: Array<[object, () => PropertyKey[]]> = [
    [window, () => windowKeys],
    [navigator, () => Reflect.ownKeys(navigator)],
    [document, () => Reflect.ownKeys(document)],
    [screen, () => Reflect.ownKeys(screen)],
    [Element.prototype, () => Reflect.ownKeys(Element.prototype)],
    [HTMLElement.prototype, () => Reflect.ownKeys(HTMLElement.prototype)],
  ]
  const store = globalThis as {
    __testPropertyBaseline?: Map<PropertyKey, PropertyDescriptor | undefined>[]
    __testWindowValues?: Map<string, unknown>
  }
  if (!store.__testPropertyBaseline) {
    store.__testPropertyBaseline = targets.map(
      ([target, keys]) => new Map(keys().map((key) => [key, Object.getOwnPropertyDescriptor(target, key)]))
    )
    store.__testWindowValues = new Map(windowKeys.map((key) => [key, Reflect.get(window, key)]))
    return
  }
  targets.forEach(([target, keys], index) => {
    const baseline = store.__testPropertyBaseline![index]!
    for (const key of keys()) {
      if (!baseline.get(key)) Reflect.deleteProperty(target, key)
    }
    for (const [key, original] of baseline) {
      if (original && !sameDescriptor(Object.getOwnPropertyDescriptor(target, key), original)) {
        Object.defineProperty(target, key, original)
      }
    }
  })
  for (const [key, value] of store.__testWindowValues!) {
    if (Reflect.get(window, key) !== value) Reflect.set(window, key, value)
  }
}

function sameDescriptor(a: PropertyDescriptor | undefined, b: PropertyDescriptor): boolean {
  return a !== undefined && a.value === b.value && a.get === b.get && a.set === b.set
}
