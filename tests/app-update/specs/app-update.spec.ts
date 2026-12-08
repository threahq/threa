import { test, expect } from "@playwright/test"
import {
  controlApi,
  waitForControlled,
  fixtureVersion,
  importLazyFixture,
  hasCacheEntry,
  hasCustomCache,
  createDomainCacheSentinel,
  setLocalDraftSentinel,
  getLocalDraftSentinel,
  precacheNames,
  seedPrecacheEntry,
  runGc,
  workerStatus,
  requestUpdate,
  SW_SETTLE_TIMEOUT,
} from "../support/control"

interface Generation {
  buildId: string
  entryAsset: string
}

async function generations(): Promise<Record<string, Generation>> {
  const state = await controlApi.state()
  return state.generations as Record<string, Generation>
}

async function installWaiting(page: import("@playwright/test").Page, version: string): Promise<void> {
  await controlApi.setDeployed(version)
  await controlApi.setLatest(version)
  const buildId = (await generations())[version].buildId
  await expect
    .poll(
      async () => {
        await requestUpdate(page)
        return workerStatus(page, "waiting")
      },
      { timeout: SW_SETTLE_TIMEOUT }
    )
    .toEqual({ buildId, ready: true })
}

test.describe.configure({ mode: "serial" })

test.beforeEach(async ({ page }) => {
  await controlApi.reset()
  await page.goto("/")
  await waitForControlled(page)
})

test("baseline offline reload keeps build A", async ({ page, context }) => {
  await context.setOffline(true)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect.poll(() => fixtureVersion(page)).toBe("A")
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
})

test("ready build B applies in one reload", async ({ page }) => {
  await createDomainCacheSentinel(page, "threa-test-domain", "/__domain-sentinel")
  await installWaiting(page, "B")
  const button = page.getByRole("button", { name: /reload and update/i })
  await button.waitFor()
  const reloads: string[] = []
  page.on("framenavigated", (frame) => frame === page.mainFrame() && reloads.push(frame.url()))

  await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), button.click()])
  await expect.poll(() => fixtureVersion(page), { timeout: SW_SETTLE_TIMEOUT }).toBe("B")
  expect(reloads).toHaveLength(1)
  // A hard-reset fallback also lands on B, but it deletes every cache.
  expect(await hasCustomCache(page, "threa-test-domain")).toBe(true)
})

test("ready build B applies offline in one reload without clearing domain data", async ({ page, context }) => {
  await createDomainCacheSentinel(page, "threa-test-domain", "/__domain-sentinel")
  await setLocalDraftSentinel(page, "threa-test-draft", "saved")
  await installWaiting(page, "B")
  const button = page.getByRole("button", { name: /reload and update/i })
  await button.waitFor()
  const reloads: string[] = []
  page.on("framenavigated", (frame) => frame === page.mainFrame() && reloads.push(frame.url()))

  await context.setOffline(true)
  await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), button.click()])
  await expect.poll(() => fixtureVersion(page), { timeout: SW_SETTLE_TIMEOUT }).toBe("B")
  expect(reloads).toHaveLength(1)
  expect(await hasCustomCache(page, "threa-test-domain")).toBe(true)
  expect(await getLocalDraftSentinel(page, "threa-test-draft")).toBe("saved")
})

test("old A tab imports its precached lazy chunk offline after B activates", async ({ page, context }) => {
  const oldTab = await context.newPage()
  await oldTab.goto("/")
  await waitForControlled(oldTab)

  await installWaiting(page, "B")
  const button = page.getByRole("button", { name: /reload and update/i })
  await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), button.click()])
  await expect.poll(() => fixtureVersion(page)).toBe("B")
  expect(await fixtureVersion(oldTab)).toBe("A")

  await context.setOffline(true)
  expect(await importLazyFixture(oldTab)).toBe("A")
  const lazyUrl = await oldTab.evaluate(() => window.__fixtureLazyUrl)
  expect(lazyUrl).toBeTruthy()
  expect(await hasCacheEntry(oldTab, lazyUrl!)).toBe(true)
})

for (const failure of ["interrupted", "corrupted"] as const) {
  test(`${failure} B entry install preserves A and domain data`, async ({ page }) => {
    await createDomainCacheSentinel(page, "threa-test-domain", "/__domain-sentinel")
    await setLocalDraftSentinel(page, "threa-test-draft", "saved")
    const entry = (await generations()).B.entryAsset
    if (failure === "interrupted") await controlApi.failAsset(entry)
    else await controlApi.corruptAsset(entry)

    await controlApi.setDeployed("B")
    await controlApi.setLatest("B")
    await requestUpdate(page)

    // A failed install ends `redundant`; how long the browser then keeps
    // pointing `installing` at that dead worker is its own business, and
    // Firefox takes longer than Chromium. What must hold is that B never
    // reaches `waiting` and the install stops being live.
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const r = await navigator.serviceWorker.getRegistration()
            const installing = r?.installing?.state ?? null
            return { waiting: r?.waiting?.state ?? null, installing: installing === "redundant" ? null : installing }
          }),
        { timeout: SW_SETTLE_TIMEOUT }
      )
      .toEqual({ waiting: null, installing: null })
    expect(await fixtureVersion(page)).toBe("A")
    expect(await hasCustomCache(page, "threa-test-domain")).toBe(true)
    expect(await getLocalDraftSentinel(page, "threa-test-draft")).toBe("saved")
  })
}

test("failed sw.js with latest B neither offers reload nor blinds A", async ({ page }) => {
  await controlApi.setDeployed("B")
  await controlApi.setLatest("B")
  await controlApi.failWorker(true)
  await requestUpdate(page)

  expect(await fixtureVersion(page)).toBe("A")
  await expect(page.getByRole("button", { name: /reload and update/i })).not.toBeAttached()
})

test("ready B with server latest C reloads to B without wiping caches", async ({ page }) => {
  await createDomainCacheSentinel(page, "threa-test-domain", "/__domain-sentinel")
  await installWaiting(page, "B")
  await controlApi.setLatest("C")
  const reloads: string[] = []
  page.on("framenavigated", (frame) => frame === page.mainFrame() && reloads.push(frame.url()))

  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.getByRole("button", { name: /reload and update/i }).click(),
  ])
  await expect.poll(() => fixtureVersion(page), { timeout: SW_SETTLE_TIMEOUT }).toBe("B")
  expect(reloads).toHaveLength(1)
  expect(await hasCustomCache(page, "threa-test-domain")).toBe(true)
})

test("C superseding waiting B retains A and C precaches and removes B", async ({ page }) => {
  const info = await generations()
  await installWaiting(page, "B")
  expect(await precacheNames(page)).toEqual(
    expect.arrayContaining([`workbox-precache-${info.A.buildId}`, `workbox-precache-${info.B.buildId}`])
  )

  await controlApi.setDeployed("C")
  await controlApi.setLatest("C")
  await expect
    .poll(
      async () => {
        await requestUpdate(page)
        return workerStatus(page, "waiting")
      },
      { timeout: SW_SETTLE_TIMEOUT }
    )
    .toEqual({
      buildId: info.C.buildId,
      ready: true,
    })

  await runGc(page)
  await expect
    .poll(async () => (await precacheNames(page)).sort())
    .toEqual([`workbox-precache-${info.A.buildId}`, `workbox-precache-${info.C.buildId}`].sort())
})

test("asset fallback rejects poisoned HTML and returns valid retained JS offline", async ({ page, context }) => {
  const blank = await context.newPage()
  await blank.goto("/recover/blank.html")
  await expect(blank).toHaveTitle("blank")

  const url = "/assets/legacy-poison-12345678.js"
  await seedPrecacheEntry(page, "workbox-precache-poison", url, "<!doctype html>poison", "text/html")
  await seedPrecacheEntry(page, "workbox-precache-valid", url, "export default 'retained'")
  await context.setOffline(true)

  expect(await page.evaluate((assetUrl) => import(assetUrl).then((mod) => mod.default), url)).toBe("retained")
})

test("unknown client retains legacy precache until it closes", async ({ page, context }) => {
  const blank = await context.newPage()
  await blank.goto("/recover/blank.html")
  await expect(blank).toHaveTitle("blank")
  await seedPrecacheEntry(page, "workbox-precache-legacy-v1", "/legacy-asset.js", "legacy")
  await createDomainCacheSentinel(page, "threa-test-domain", "/__domain-sentinel")

  await runGc(page)
  await expect.poll(() => precacheNames(page)).toContain("workbox-precache-legacy-v1")
  await blank.close()
  await expect
    .poll(
      async () => {
        await runGc(page)
        return precacheNames(page)
      },
      { timeout: 15000 }
    )
    .not.toContain("workbox-precache-legacy-v1")
  expect(await hasCustomCache(page, "threa-test-domain")).toBe(true)
})
