import {
  test,
  expect,
  request as playwrightRequest,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test"
import {
  clickReplyInThread,
  expectApiOk,
  hasCachedBootstrapForAccount,
  loginAndCreateWorkspace,
  runOnIndexedDb,
  sendApiOk,
  sendPanelReply,
  waitForRealThreadPanel,
} from "./helpers"

test.describe.configure({ timeout: 240_000 })

const HEAD_PROBE_CURSOR = "9223372036854775807"
const SLOW_BOOTSTRAP_DELAY_MS = 6_500
const QUIET_MS = 2_500
const TAIL_SETTLE_MS = 600

interface RegionSnapshot {
  sidebar: string | null
  timeline: string | null
  panel: string | null
}

interface RecordedSnapshot {
  t: number
  snap: RegionSnapshot
}

function snapshotRegions(): RegionSnapshot {
  const nav = document.querySelector('[role="navigation"][aria-label="Sidebar navigation"]')
  const rows = nav ? Array.from(nav.querySelectorAll('a[href*="/s/"]')) : []
  const openStreams = [
    location.pathname.match(/\/s\/([^/]+)/)?.[1],
    ...(new URLSearchParams(location.search).get("panel") ?? "").split(/[-.*]+/),
  ].filter((id): id is string => !!id)
  const sidebar =
    rows.length === 0
      ? null
      : rows
          .filter((link) => !openStreams.some((id) => link.getAttribute("href")?.includes(`/s/${id}`)))
          .map((link) => {
            const name = link.querySelector("span.text-sm.truncate")
            const preview = link.querySelector("span.flex-1.truncate")
            const unread = name?.classList.contains("font-semibold") ? "*" : ""
            return `${unread}${name?.textContent?.trim() ?? "?"} | ${preview?.textContent?.trim() ?? ""}`
          })
          .join("\n")
  const tailOf = (root: Element | null): string | null => {
    if (!root) return null
    if (root.querySelector('[data-testid="settle-mask"]')) return null
    const rows = root.querySelectorAll("[data-event-id]")
    return rows.length === 0 ? null : rows[rows.length - 1].getAttribute("data-event-id")
  }
  return {
    sidebar,
    timeline: tailOf(document.querySelector('[data-testid="main-pane"]')),
    panel: tailOf(document.querySelector('[data-testid="panel"]')),
  }
}

function installRegionObserver(): void {
  const records: RecordedSnapshot[] = []
  ;(window as unknown as { __coldOpenRecords: RecordedSnapshot[] }).__coldOpenRecords = records
  let last = ""
  const observer = new MutationObserver(() => {
    const snap = snapshotRegions()
    const key = JSON.stringify(snap)
    if (key === last) return
    last = key
    records.push({ t: Math.round(performance.now()), snap })
  })
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "data-event-id", "data-testid"],
  })
}

const OBSERVER_SOURCE = `${snapshotRegions.toString()}\n${installRegionObserver.toString()}\ninstallRegionObserver()`

function readRecords(page: Page): Promise<RecordedSnapshot[]> {
  return page.evaluate(() => (window as unknown as { __coldOpenRecords?: RecordedSnapshot[] }).__coldOpenRecords ?? [])
}

const REGIONS = ["sidebar", "timeline", "panel"] as const

interface Analysis {
  paints: Record<(typeof REGIONS)[number], string[]>
  changes: number[]
}

function analyse(records: RecordedSnapshot[]): Analysis {
  const paints = { sidebar: [] as string[], timeline: [] as string[], panel: [] as string[] }
  const changedAt = new Map<number, Set<(typeof REGIONS)[number]>>()
  for (const region of REGIONS) {
    let prev: string | null = null
    records.forEach((record, index) => {
      const value = record.snap[region]
      if (value === null) return
      if (prev !== null && value !== prev) {
        const regions = changedAt.get(index) ?? new Set()
        regions.add(region)
        changedAt.set(index, regions)
      }
      if (paints[region][paints[region].length - 1] !== value) paints[region].push(value)
      prev = value
    })
  }
  const changes: number[] = []
  for (const index of [...changedAt.keys()].sort((a, b) => a - b)) {
    const regions = changedAt.get(index)!
    const last = changes.at(-1)
    const isTailSettle =
      last !== undefined &&
      regions.size === 1 &&
      regions.has("timeline") &&
      changedAt.get(last)!.has("timeline") &&
      records[index].t - records[last].t <= TAIL_SETTLE_MS
    if (isTailSettle) {
      const tails = paints.timeline
      tails.splice(tails.length - 2, 1)
      continue
    }
    changes.push(index)
  }
  return { paints, changes }
}

function describeRecords(records: RecordedSnapshot[]): string {
  return records
    .map((r, i) => {
      const sidebar = r.snap.sidebar === null ? "-" : r.snap.sidebar.replace(/\n/g, " || ")
      const timeline = r.snap.timeline ?? "-"
      const panel = r.snap.panel ?? "-"
      return `#${i} t=${r.t}ms sidebar=[${sidebar}] timeline=${timeline} panel=${panel}`
    })
    .join("\n")
}

async function apiLogin(baseURL: string, email: string, name: string): Promise<APIRequestContext> {
  const api = await playwrightRequest.newContext({ baseURL })
  await expectApiOk(await api.post("/api/dev/login", { data: { email, name } }), `login ${email}`)
  return api
}

async function createChannel(api: APIRequestContext, workspaceId: string, slug: string): Promise<string> {
  const response = await api.post(`/api/workspaces/${workspaceId}/streams`, {
    data: { type: "channel", slug, visibility: "public" },
  })
  await expectApiOk(response, `create #${slug}`)
  return ((await response.json()) as { stream: { id: string } }).stream.id
}

async function postMessage(api: APIRequestContext, workspaceId: string, streamId: string, content: string) {
  await sendApiOk(
    () => api.post(`/api/workspaces/${workspaceId}/messages`, { data: { streamId, content } }),
    `post "${content}"`
  )
}

async function syncHead(api: APIRequestContext, workspaceId: string): Promise<bigint> {
  const response = await api.get(`/api/workspaces/${workspaceId}/sync?after=${HEAD_PROBE_CURSOR}&limit=1`)
  await expectApiOk(response, "read sync head")
  return BigInt(((await response.json()) as { head: string }).head)
}

async function markRead(api: APIRequestContext, workspaceId: string, streamId: string): Promise<void> {
  const list = await api.get(`/api/workspaces/${workspaceId}/streams/${streamId}/events?limit=50`)
  await expectApiOk(list, "list events for read marker")
  const events = ((await list.json()) as { events: Array<{ id: string; sequence: string | number }> }).events
  const latest = [...events].sort((a, b) => Number(a.sequence) - Number(b.sequence)).at(-1)
  if (!latest) throw new Error(`no events to mark read in ${streamId}`)
  await expectApiOk(
    await api.post(`/api/workspaces/${workspaceId}/streams/${streamId}/read`, { data: { lastEventId: latest.id } }),
    "mark read"
  )
}

async function readIdbRows<T>(page: Page, table: string): Promise<T[]> {
  return page.evaluate(async (tableName) => {
    const out: unknown[] = []
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const rows = await new Promise<unknown[]>((resolve) => {
        const req = indexedDB.open(name)
        req.onerror = () => resolve([])
        req.onsuccess = () => {
          const db = req.result
          if (!db.objectStoreNames.contains(tableName)) {
            db.close()
            return resolve([])
          }
          const get = db.transaction(tableName, "readonly").objectStore(tableName).getAll()
          get.onerror = () => {
            db.close()
            resolve([])
          }
          get.onsuccess = () => {
            db.close()
            resolve(get.result)
          }
        }
      })
      out.push(...rows)
    }
    return out as T[]
  }, table) as Promise<T[]>
}

async function swControls(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    if (!navigator.serviceWorker) return false
    await navigator.serviceWorker.ready.catch(() => null)
    return !!navigator.serviceWorker.controller
  })
}

async function cacheSnapshotInServiceWorker(page: Page, workspaceId: string): Promise<boolean> {
  if (!(await swControls(page))) return false
  await page.evaluate(async () => {
    await caches.delete("push-bootstrap")
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect
    .poll(() => hasCachedBootstrapForAccount(page, workspaceId), {
      timeout: 15000,
      message: "SW never cached the bootstrap on hide",
    })
    .toBe(true)
  await keepSnapshotOnClose(page)
  return true
}

async function keepSnapshotOnClose(page: Page): Promise<void> {
  await page.evaluate(() =>
    window.addEventListener("visibilitychange", (event) => event.stopImmediatePropagation(), { capture: true })
  )
}

interface Fixture {
  testId: string
  workspaceId: string
  url: string
  home: string
  thread: string
  readElsewhere: string
  unreadElsewhere: string
  renamed: string
  renamedSlug: string
  doomed: string
  doomedSlug: string
  owner: APIRequestContext
  other: APIRequestContext
  otherName: string
  before: RegionSnapshot
  swArmed: boolean
}

async function arrange(page: Page, context: BrowserContext): Promise<Fixture> {
  const { testId } = await loginAndCreateWorkspace(page, "cold-open")
  const workspaceId = page.url().match(/\/w\/([^/?]+)/)![1]
  const baseURL = new URL(page.url()).origin
  const owner = context.request

  const slugs = {
    home: `home-${testId}`,
    readElsewhere: `read-elsewhere-${testId}`,
    unreadElsewhere: `unread-elsewhere-${testId}`,
    renamed: `renamed-${testId}`,
    doomed: `doomed-${testId}`,
  }
  const ids = {
    home: await createChannel(owner, workspaceId, slugs.home),
    readElsewhere: await createChannel(owner, workspaceId, slugs.readElsewhere),
    unreadElsewhere: await createChannel(owner, workspaceId, slugs.unreadElsewhere),
    renamed: await createChannel(owner, workspaceId, slugs.renamed),
    doomed: await createChannel(owner, workspaceId, slugs.doomed),
  }

  const otherName = `Other ${testId}`
  const other = await apiLogin(baseURL, `cold-open-other-${testId}@example.com`, otherName)
  await expectApiOk(
    await other.post(`/api/dev/workspaces/${workspaceId}/join`, { data: { role: "member" } }),
    "other joins workspace"
  )
  for (const streamId of Object.values(ids)) {
    await expectApiOk(
      await other.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`),
      "other joins channel"
    )
  }

  await page.goto(`/w/${workspaceId}/s/${ids.home}`)
  await expect(page.getByRole("heading", { name: `#${slugs.home}`, level: 1 })).toBeVisible({ timeout: 10000 })

  const parentMessage = `parent ${testId}`
  await page.locator("[contenteditable='true']").click()
  await page.keyboard.type(parentMessage)
  await page.keyboard.press("Meta+Enter")
  const parentRow = page.getByRole("main").locator(".message-item").filter({ hasText: parentMessage }).first()
  await expect(parentRow).toBeVisible({ timeout: 10000 })
  await clickReplyInThread(parentRow)
  await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 10000 })
  await sendPanelReply(page, `first reply ${testId}`)
  await expect(page.getByTestId("panel").getByText(`first reply ${testId}`)).toBeVisible({ timeout: 10000 })
  await waitForRealThreadPanel(page)
  const thread = (await page.getByTestId("panel").getAttribute("data-panel-tab"))!
  expect(thread.startsWith("draft:")).toBe(false)

  const nav = page.getByRole("navigation", { name: "Sidebar navigation" })
  for (const [key, streamId] of Object.entries(ids)) {
    await postMessage(other, workspaceId, streamId, `seed ${key} ${testId}`)
    await expect(nav.locator("a", { hasText: `seed ${key} ${testId}` })).toBeVisible({ timeout: 15000 })
  }
  await postMessage(other, workspaceId, thread, `seed thread ${testId}`)
  await expect(page.getByTestId("panel").getByText(`seed thread ${testId}`)).toBeVisible({ timeout: 15000 })

  await expect
    .poll(
      async () => {
        const streams = await readIdbRows<{ id: string; lastMessagePreview?: { content: string } | null }>(
          page,
          "streamsByWorkspace"
        )
        const events = await readIdbRows<{ streamId: string }>(page, "eventsByWorkspace")
        const previews = Object.values(ids).every((id) =>
          streams.some((s) => s.id === id && s.lastMessagePreview?.content.includes("seed"))
        )
        return previews && events.filter((e) => e.streamId === thread).length >= 2
      },
      { timeout: 15000, message: "IndexedDB never caught up with the live seed" }
    )
    .toBe(true)

  const swArmed = await cacheSnapshotInServiceWorker(page, workspaceId)
  const before = await page.evaluate(snapshotRegions)
  expect(before.sidebar, "pre-close sidebar painted").not.toBeNull()
  expect(before.timeline, "pre-close timeline painted").not.toBeNull()
  expect(before.panel, "pre-close panel painted").not.toBeNull()
  const url = page.url()
  await page.close()

  return {
    testId,
    workspaceId,
    url,
    home: ids.home,
    thread,
    readElsewhere: ids.readElsewhere,
    unreadElsewhere: ids.unreadElsewhere,
    renamed: ids.renamed,
    renamedSlug: slugs.renamed,
    doomed: ids.doomed,
    doomedSlug: slugs.doomed,
    owner,
    other,
    otherName,
    before,
    swArmed,
  }
}

async function openGap(f: Fixture, minimumEntries: number) {
  const start = await syncHead(f.other, f.workspaceId)
  const { workspaceId } = f
  const entryCount = async () => {
    const response = await f.owner.get(`/api/workspaces/${workspaceId}/sync?after=${start}&limit=500`)
    await expectApiOk(response, "measure owner's catch-up gap")
    return ((await response.json()) as { entries: unknown[] }).entries.length
  }

  await postMessage(f.other, workspaceId, f.home, `gap home 1 ${f.testId}`)
  await postMessage(f.other, workspaceId, f.readElsewhere, `gap read-elsewhere ${f.testId}`)
  await postMessage(f.other, workspaceId, f.unreadElsewhere, `gap unread-elsewhere ${f.testId}`)
  const lastThread = `gap thread ${f.testId}`
  await postMessage(f.other, workspaceId, f.thread, lastThread)
  await markRead(f.owner, workspaceId, f.readElsewhere)
  await expectApiOk(
    await f.owner.patch(`/api/workspaces/${workspaceId}/streams/${f.renamed}`, {
      data: { slug: `${f.renamedSlug}-v2` },
    }),
    "rename channel"
  )
  await expectApiOk(await f.owner.post(`/api/workspaces/${workspaceId}/streams/${f.doomed}/archive`), "archive channel")

  let lastHome = `gap home 1 ${f.testId}`
  let entries = await entryCount()
  let n = 1
  while (entries < minimumEntries) {
    const batch = Math.min(5, minimumEntries - entries)
    for (let i = 0; i < batch; i++) {
      n += 1
      lastHome = `gap home ${n} ${f.testId}`
      await postMessage(f.other, workspaceId, f.home, lastHome)
    }
    entries = await entryCount()
  }
  return { entries, lastHome, lastThread }
}

interface Reopened {
  page: Page
  records: RecordedSnapshot[]
  analysis: Analysis
}

async function reopen(
  context: BrowserContext,
  f: Fixture,
  landed: { lastHome: string; lastThread: string } | null,
  options: { slowBootstrap?: boolean } = {}
): Promise<Reopened> {
  const page = await context.newPage()
  await page.addInitScript({ content: OBSERVER_SOURCE })
  let delayedBootstraps = 0
  let showCachedState = () => {}
  const cachedStateShown = new Promise<void>((resolve) => (showCachedState = resolve))
  if (landed) {
    await context.route(
      (url) => url.pathname.startsWith("/api/workspaces/") && url.pathname.endsWith("/bootstrap"),
      async (route) => {
        delayedBootstraps += 1
        if (options.slowBootstrap) await new Promise((resolve) => setTimeout(resolve, SLOW_BOOTSTRAP_DELAY_MS))
        else await cachedStateShown
        await route.continue()
      }
    )
  }
  await page.goto(f.url)

  const nav = page.getByRole("navigation", { name: "Sidebar navigation" })
  await expect(nav.locator('a[href*="/s/"]').first()).toBeVisible({ timeout: 20000 })
  if (landed) {
    await expect.poll(() => delayedBootstraps, { message: "the held bootstrap handler never ran" }).toBeGreaterThan(0)
    await expect
      .poll(
        async () =>
          (await readRecords(page)).some(({ snap }) => REGIONS.every((region) => snap[region] === f.before[region])),
        { timeout: 20000, message: "the cached state never painted while the bootstrap was held" }
      )
      .toBe(true)
    showCachedState()
    await expect(nav.locator("a", { hasText: landed.lastHome })).toBeVisible({ timeout: 40000 })
    await expect(nav.locator("a", { hasText: `${f.renamedSlug}-v2` })).toBeVisible({ timeout: 40000 })
    await expect(page.getByRole("main").locator(".message-item", { hasText: landed.lastHome })).toBeVisible({
      timeout: 40000,
    })
    await expect(page.getByTestId("panel").locator(".message-item", { hasText: landed.lastThread })).toBeVisible({
      timeout: 40000,
    })
  } else {
    await expect(page.getByTestId("panel").getByText(`seed thread ${f.testId}`)).toBeVisible({ timeout: 20000 })
  }

  let seen = -1
  await expect
    .poll(
      async () => {
        const count = (await readRecords(page)).length
        if (count === seen) return "quiet"
        seen = count
        await page.waitForTimeout(QUIET_MS)
        return "moving"
      },
      { timeout: 60000, message: "the DOM never went quiet after the reopen" }
    )
    .toBe("quiet")

  const records = await readRecords(page)
  return { page, records, analysis: analyse(records) }
}

function expectTwoStates(f: Fixture, { records, analysis }: Reopened, expectChange: boolean): void {
  const trail = `\n${describeRecords(records)}`
  for (const region of REGIONS) {
    expect(analysis.paints[region][0], `${region} first paint is the cached state${trail}`).toBe(f.before[region])
    expect(
      analysis.paints[region].length,
      `${region} painted ${analysis.paints[region].length} distinct states, at most 2 allowed${trail}`
    ).toBeLessThanOrEqual(2)
  }
  expect(
    analysis.changes.length,
    `regions changed in ${analysis.changes.length} separate mutation batches (${analysis.changes.join(", ")}); ${
      expectChange ? "one" : "none"
    } allowed${trail}`
  ).toBe(expectChange ? 1 : 0)
}

test.describe("Cold open lands in two states", () => {
  test.use({ viewport: { width: 1280, height: 1200 } })
  test.beforeEach(({ context }) => runOnIndexedDb(context))

  test("no gap: the cached state paints once and nothing moves", async ({ page, context }) => {
    const f = await arrange(page, context)
    const reopened = await reopen(context, f, null)
    expectTwoStates(f, reopened, false)
  })

  test("a large gap lands in one render", async ({ page, context }) => {
    const f = await arrange(page, context)
    const gap = await openGap(f, 220)
    expect(gap.entries).toBeGreaterThanOrEqual(220)
    const reopened = await reopen(context, f, gap)
    expectTwoStates(f, reopened, true)
  })

  test("a slow bootstrap keeps the cached state until everything lands", async ({ page, context }) => {
    const f = await arrange(page, context)
    const gap = await openGap(f, 10)
    const reopened = await reopen(context, f, gap, { slowBootstrap: true })
    expectTwoStates(f, reopened, true)
  })
})
