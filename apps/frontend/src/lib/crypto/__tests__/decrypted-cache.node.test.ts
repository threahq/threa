import { describe, expect, it, vi } from "vitest"
import { clearAllDecrypted, createDecryptedCache, registerDecryptedCache, type DecryptStatus } from "../decrypted-cache"

interface Entry {
  status: DecryptStatus
  value: string | null
}

function makeCache(overrides: Partial<Parameters<typeof createDecryptedCache<Entry>>[0]> = {}) {
  return createDecryptedCache<Entry>({
    subscription: "per-key",
    pending: () => ({ status: "pending", value: null }),
    ...overrides,
  })
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe("createDecryptedCache", () => {
  it("caches the settled entry and short-circuits a later request", async () => {
    const cache = makeCache()
    const run = vi.fn().mockResolvedValue({ status: "decrypted", value: "hi" } satisfies Entry)
    await cache.request("k", run)
    expect(cache.peek("k")).toEqual({ status: "decrypted", value: "hi" })
    await cache.request("k", run)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("coalesces concurrent requests for the same key into one decrypt", async () => {
    const cache = makeCache()
    const run = vi.fn().mockResolvedValue({ status: "decrypted", value: "x" } satisfies Entry)
    await Promise.all([cache.request("k", run), cache.request("k", run), cache.request("k", run)])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("drops an in-flight decrypt that resolves after clear (no plaintext past lock)", async () => {
    const cache = makeCache()
    const d = deferred<Entry>()
    const pending = cache.request("k", () => d.promise)
    expect(cache.peek("k")).toEqual({ status: "pending", value: null })

    cache.clear()
    expect(cache.peek("k")).toBeUndefined()

    d.resolve({ status: "decrypted", value: "secret" })
    await pending
    expect(cache.peek("k")).toBeUndefined()
  })
})

describe("subscribeMany", () => {
  it("should notify once per microtask when several subscribed keys change together", async () => {
    const cache = makeCache()
    const listener = vi.fn()
    cache.subscribeMany(["a", "b"], listener)

    cache.prime("a", { status: "decrypted", value: "1" })
    cache.prime("b", { status: "decrypted", value: "2" })
    cache.replace("a", { status: "decrypted", value: "3" })
    expect(listener).not.toHaveBeenCalled()

    await Promise.resolve()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it("should not notify when only an unsubscribed key changes", async () => {
    const cache = makeCache()
    const listener = vi.fn()
    cache.subscribeMany(["a"], listener)

    cache.prime("other", { status: "decrypted", value: "x" })
    await Promise.resolve()
    expect(listener).not.toHaveBeenCalled()
  })

  it("should drop a scheduled notification when unsubscribed before it flushes", async () => {
    const cache = makeCache()
    const listener = vi.fn()
    const unsubscribe = cache.subscribeMany(["a"], listener)

    cache.prime("a", { status: "decrypted", value: "x" })
    unsubscribe()
    await Promise.resolve()
    expect(listener).not.toHaveBeenCalled()
  })
})

describe("replace", () => {
  it("should overwrite a decrypted entry with one notification when skipPrime would keep it", () => {
    const cache = makeCache({ skipPrime: (existing) => existing?.status === "decrypted" })
    cache.prime("k", { status: "decrypted", value: "old" })
    const listener = vi.fn()
    cache.subscribe("k", listener)

    cache.prime("k", { status: "decrypted", value: "ignored" })
    cache.replace("k", { status: "decrypted", value: "new" })

    expect(cache.peek("k")).toEqual({ status: "decrypted", value: "new" })
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe("lock-clear registry", () => {
  it("clearAllDecrypted clears an auto-registered cache instance", async () => {
    const cache = makeCache()
    await cache.request("k", async () => ({ status: "decrypted", value: "x" }))
    expect(cache.peek("k")).toEqual({ status: "decrypted", value: "x" })
    clearAllDecrypted()
    expect(cache.peek("k")).toBeUndefined()
  })
  it("runs every registered clear even when one throws, then surfaces the failure", async () => {
    const cache = makeCache()
    await cache.request("k", async () => ({ status: "decrypted", value: "x" }))
    let armed = true
    registerDecryptedCache(() => {
      if (armed) {
        armed = false
        throw new Error("boom")
      }
    })
    expect(() => clearAllDecrypted()).toThrow()
    expect(cache.peek("k")).toBeUndefined()
  })
})
