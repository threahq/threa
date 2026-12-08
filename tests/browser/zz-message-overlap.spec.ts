import { test, expect, devices, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, loginInNewContext, createChannel, expectApiOk } from "./helpers"

test.describe.configure({ timeout: 300_000 })

const LONG = (tag: string) =>
  [
    `${tag} The run now ends only when the whole crowd is dead. It's committed as \`78c97fc\`, and the APK is at https://example.test/mobslop.apk.`,
    "",
    "- **What changed:** every swipe takes one clone, the leader included. When the leader falls, the nearest clone takes its place, and the HP line is gone from the screen.",
    "- **What it does to balance:** runs basically don't end now. Over 8 seeds, only one bot run died: the bot that never steers walked into spikes at 71 m. The other 15 runs were still alive when I stopped them after about 42 minutes of game time each. A pack of 5-20 zombies kills a few clones per second, so a crowd in the thousands outlasts almost anything.",
    "- **Zombies from other lanes holding you:** I couldn't reproduce it. Bots never had a zombie cross a divider, and walls stopped only 2-5% of shots while the crowd was held. A screenshot next time it happens would pin it down.",
    "",
    "To make runs end again, I recommend tying how many clones a swipe takes to distance. Early on a swipe takes 1 clone, and later it takes more; brutes take 2× and abominations 4×. That still falls back to the crowd size you build.",
    "",
    "Should I go ahead with that?",
  ].join("\n")

function ids(page: Page) {
  const url = page.url()
  return { workspaceId: url.match(/\/w\/([^/]+)/)![1], streamId: url.match(/\/s\/([^/?]+)/)![1] }
}

/** virtua cells whose rendered box runs into the next cell's offset. */
async function cellOverlaps(page: Page) {
  return page.evaluate(() => {
    const container = document.querySelector<HTMLElement>("[data-timeline-rows] > div")
    if (!container) return { cells: 0, bad: ["no container"] }
    const cells = Array.from(container.children as HTMLCollectionOf<HTMLElement>)
      .map((el) => ({
        top: parseFloat(el.style.top),
        height: el.getBoundingClientRect().height,
        hidden: el.style.visibility === "hidden",
        text: (el.textContent ?? "").replace(/\s+/g, " ").slice(0, 40),
      }))
      .sort((a, b) => a.top - b.top)
    const bad: string[] = []
    for (let i = 1; i < cells.length; i++) {
      const prev = cells[i - 1]
      const gap = cells[i].top - (prev.top + prev.height)
      if (Math.abs(gap) > 1)
        bad.push(
          `gap=${gap.toFixed(1)} after "${prev.text}" (h=${prev.height.toFixed(1)}${prev.hidden ? " hidden" : ""})`
        )
    }
    return { cells: cells.length, bad }
  })
}

/** virtua's cached size per mounted cell vs the cell's rendered height, read off the React fiber. */
async function cacheMismatch(page: Page) {
  return page.evaluate(() => {
    const container = document.querySelector<HTMLElement>("[data-timeline-rows] > div")
    if (!container) return { checked: 0, bad: ["no container"] }
    const fiberKey = Object.keys(container).find((k) => k.startsWith("__reactFiber"))
    if (!fiberKey) return { checked: 0, bad: ["no fiber"] }
    type Fiber = {
      return: Fiber | null
      memoizedProps: Record<string, unknown> | null
      ref?: { current?: { cache?: unknown; getItemSize?: (i: number) => number } }
    }
    let fiber = (container as unknown as Record<string, Fiber>)[fiberKey]
    let handle: { getItemSize?: (i: number) => number } | undefined
    for (let f: Fiber | null = fiber; f; f = f.return) {
      if (f.memoizedProps && f.memoizedProps.bufferSize === 2000) {
        handle = (f.ref as { current?: { getItemSize?: (i: number) => number } } | undefined)?.current
        break
      }
    }
    if (!handle?.getItemSize) return { checked: 0, bad: ["no virtualizer handle"] }
    const h = handle as {
      getItemSize: (i: number) => number
      getItemOffset: (i: number) => number
      findItemIndex: (o: number) => number
      cache: [number[], number]
    }
    const count = h.cache[0].length
    const bad: string[] = []
    let checked = 0
    for (const cell of Array.from(container.children as HTMLCollectionOf<HTMLElement>)) {
      const top = parseFloat(cell.style.top)
      // virtua mangles ListItem's props, so recover the index from the offset.
      let index: number | undefined
      const guess = h.findItemIndex(top)
      for (const i of [guess, guess - 1, guess + 1, guess + 2]) {
        if (i >= 0 && i < count && Math.abs(h.getItemOffset(i) - top) < 0.5) {
          index = i
          break
        }
      }
      if (index === undefined) {
        bad.push(`no index for top=${top}`)
        continue
      }
      checked++
      const cached = handle.getItemSize(index)
      const rendered = cell.getBoundingClientRect().height
      if (Math.abs(cached - rendered) > 1) {
        bad.push(
          `idx=${index} cached=${cached.toFixed(1)} rendered=${rendered.toFixed(1)} "${(cell.textContent ?? "").replace(/\s+/g, " ").slice(0, 30)}"`
        )
      }
    }
    return { checked, count, bad }
  })
}

async function post(page: Page, workspaceId: string, streamId: string, content: string) {
  await expect
    .poll(
      async () =>
        (await page.request.post(`/api/workspaces/${workspaceId}/messages`, { data: { streamId, content } })).status(),
      {
        timeout: 10000,
      }
    )
    .toBe(201)
}

test("cold open at the marker while the cached window slides under a socket append", async ({ page, browser }) => {
  const owner = await loginAndCreateWorkspace(page, "overlap")
  const prefix = `[${owner.testId}]`
  await createChannel(page, `overlap-${owner.testId}`)
  const { workspaceId, streamId } = ids(page)
  await expectApiOk(
    await page.request.patch(`/api/workspaces/${workspaceId}/preferences`, { data: { unreadOpenPosition: "marker" } }),
    "pref"
  )
  for (let i = 1; i <= 70; i++) {
    await post(page, workspaceId, streamId, i % 4 === 0 ? LONG(`${prefix} long-${i}`) : `${prefix} short-${i}`)
  }
  await post(page, workspaceId, streamId, LONG(`${prefix} A`))

  // Phone visits once (fills IDB with the window), then leaves.
  const mobile = await browser.newContext({ ...devices["Pixel 7"], storageState: await page.context().storageState() })
  const phone = await mobile.newPage()
  await phone.goto(`/w/${workspaceId}/s/${streamId}`)
  await expect(
    phone
      .getByRole("main")
      .locator(".message-item")
      .filter({ hasText: `${prefix} A` })
      .first()
  ).toBeVisible({
    timeout: 30000,
  })
  await phone.waitForTimeout(1500)
  await phone.goto(`/w/${workspaceId}/drafts`)
  await phone.waitForTimeout(800)
  // The owner's desktop tab must leave too, or it auto-reads the unreads.
  await page.goto(`/w/${workspaceId}/drafts`)
  await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/drafts`))

  // Another member posts unreads while the phone is away (marker landing on reopen).
  const other = await loginInNewContext(browser, `overlap-b-${owner.testId}@example.com`, `Overlap B`)
  await expectApiOk(
    await other.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, { data: { role: "member", name: "B" } }),
    "join ws"
  )
  await expectApiOk(
    await other.page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`, { data: {} }),
    "join stream"
  )
  const unreadCount = Number(process.env.ZZ_UNREADS ?? "2")
  for (let k = 0; k < unreadCount; k++) {
    await post(
      other.page,
      workspaceId,
      streamId,
      `${prefix} away-${k} Nothing has changed since my last message.\n\nI'm waiting on your answer.`
    )
  }

  // Reopen cold with the stream bootstrap held back, so the pre-bootstrap
  // cached window is what renders; append over the socket while it is held.
  const holdMs = Number(process.env.ZZ_HOLD_MS ?? "4000")
  let release!: () => void
  const released = new Promise<void>((r) => (release = r))
  await mobile.route(/\/api\/workspaces\/[^/]+\/streams\/[^/]+\/bootstrap/, async (route) => {
    await released
    await route.continue()
  })
  const windowState = () =>
    phone.evaluate(() => {
      const rowsHost = document.querySelector<HTMLElement>("[data-timeline-rows]")
      const cells = Array.from((rowsHost?.firstElementChild?.children ?? []) as HTMLCollectionOf<HTMLElement>)
      const txt = (el: HTMLElement | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").slice(0, 30)
      const rows = document.querySelectorAll(".message-item").length
      return `path=${location.pathname} host=${!!rowsHost} cells=${cells.length} rows=${rows} first="${txt(cells[0])}" last="${txt(cells[cells.length - 1])}" divider=${Array.from(document.querySelectorAll("[data-timeline-rows] span, [data-timeline-rows] div")).some((el) => el.childElementCount === 0 && el.textContent === "New")}`
    })
  await phone.goto(`/w/${workspaceId}/s/${streamId}`)
  await expect.poll(async () => (await cellOverlaps(phone)).cells, { timeout: 30000 }).toBeGreaterThan(0)
  await phone.waitForTimeout(1000)
  console.log(`held: ${await windowState()} cache=${JSON.stringify(await cacheMismatch(phone))}`)
  for (let k = 0; k < 2; k++) {
    await post(
      other.page,
      workspaceId,
      streamId,
      `${prefix} live-${k} should a swipe take more clones the further you get?`
    )
    await phone.waitForTimeout(1500)
    console.log(`after append ${k}: ${await windowState()} cache=${JSON.stringify(await cacheMismatch(phone))}`)
  }
  await phone.waitForTimeout(holdMs)
  release()
  await phone.waitForTimeout(1500)
  console.log(`after release: ${await windowState()} cache=${JSON.stringify(await cacheMismatch(phone))}`)
  await expect(phone.getByText("New", { exact: true }).first()).toBeVisible({ timeout: 10000 })

  const results: string[] = []
  for (let t = 0; t < 25; t++) {
    const { cells, bad } = await cellOverlaps(phone)
    const cache = await cacheMismatch(phone)
    if (bad.length || cache.bad.length)
      console.log(`t=${t * 300}ms cells=${cells} ${JSON.stringify(bad)} cache=${JSON.stringify(cache)}`)
    if (t === 24) results.push(...bad, ...cache.bad)
    await phone.waitForTimeout(300)
  }
  await phone.screenshot({ path: `/tmp/claude-1000/zz-overlap-cold.png` })
  expect(results).toEqual([])
  await other.context.close()
  await mobile.close()
})
