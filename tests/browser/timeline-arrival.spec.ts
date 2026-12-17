import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, sendApiOk, generateTestId, waitForScrollIdle } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const AT_BOTTOM_PX = 1

interface Frame {
  distance: number
  anchorTop: number
  arrivalGap: number | null
}

async function seedMessages(page: Page, workspaceId: string, streamId: string, count: number): Promise<void> {
  for (let start = 1; start <= count; start += 5) {
    const end = Math.min(start + 4, count)
    await Promise.all(
      Array.from({ length: end - start + 1 }, (_, i) => start + i).map((i) =>
        postMessage(page, workspaceId, streamId, `seed msg-${String(i).padStart(3, "0")} some filler text here`)
      )
    )
  }
}

async function postMessage(page: Page, workspaceId: string, streamId: string, content: string): Promise<string> {
  const data = { streamId, content, clientMessageId: crypto.randomUUID() }
  const response = await sendApiOk(
    () => page.request.post(`/api/workspaces/${workspaceId}/messages`, { data }),
    `post ${content}`
  )
  return ((await response.json()) as { message: { id: string } }).message.id
}

function sampleArrival({ anchorText, arrivalText }: { anchorText: string; arrivalText: string }) {
  const frames: Frame[] = []
  const laterGaps: (number | null)[] = []
  Object.assign(window, { __frames: frames, __laterGaps: laterGaps })
  const rowWith = (text: string) =>
    [...document.querySelectorAll<HTMLElement>("main [data-event-id]")].find((row) => row.textContent?.includes(text))
  let scroller = rowWith(anchorText)!.parentElement!
  while (getComputedStyle(scroller).overflowY !== "auto") scroller = scroller.parentElement!
  let arrival: HTMLElement | undefined
  const gap = () => {
    if (!arrival?.isConnected) arrival = rowWith(arrivalText)
    if (!arrival) return null
    return scroller.getBoundingClientRect().bottom - arrival.getBoundingClientRect().bottom
  }
  const beat = document.body.appendChild(document.createElement("div"))
  beat.style.cssText = "position:fixed;visibility:hidden;width:1px;height:1px"
  const later = new ResizeObserver(() => {
    laterGaps.push(gap())
    if (laterGaps.length < 30) requestAnimationFrame(() => (beat.style.width = `${(laterGaps.length % 2) + 1}px`))
  })
  const resize = new ResizeObserver(() => {
    if (frames.length === 0) requestAnimationFrame(() => later.observe(beat))
    frames.push({
      distance: Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight),
      anchorTop: Math.round(rowWith(anchorText)!.getBoundingClientRect().top * 10) / 10,
      arrivalGap: gap(),
    })
  })
  const mutations = new MutationObserver(() => {
    const row = rowWith(arrivalText)
    if (!row) return
    mutations.disconnect()
    arrival = row
    resize.observe(row)
  })
  mutations.observe(scroller, { subtree: true, childList: true })
}

async function openSeededChannel(page: Page) {
  await loginAndCreateWorkspace(page)
  await createChannel(page, `pop-${generateTestId()}`, { switchToAll: false })
  const workspaceId = page.url().match(/\/w\/([^/]+)/)![1]
  const streamId = page.url().match(/\/s\/([^/?]+)/)![1]
  await seedMessages(page, workspaceId, streamId, 40)
  return { workspaceId, streamId }
}

async function waitForSettledTail(page: Page) {
  await expect(page.getByTestId("stream-timeline").getByText("seed msg-040")).toBeVisible({ timeout: 30000 })
  await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 30000 })
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const el = document.querySelector("main [data-suppress-pull-refresh]")
          return el instanceof HTMLElement ? Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) : -1
        }),
      { timeout: 15000, message: "the seeded timeline should settle at the tail" }
    )
    .toBeLessThanOrEqual(AT_BOTTOM_PX)
  await waitForScrollIdle(page, "main [data-suppress-pull-refresh]")
}

async function readFrames(page: Page): Promise<Frame[]> {
  return page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)
}

async function readLaterGaps(page: Page): Promise<(number | null)[]> {
  return page.evaluate(() => (window as unknown as { __laterGaps: (number | null)[] }).__laterGaps)
}

async function arrivalGapNow(page: Page, text: string): Promise<number> {
  return page.evaluate((text) => {
    const row = [...document.querySelectorAll<HTMLElement>("main [data-event-id]")].find((r) =>
      r.textContent?.includes(text)
    )!
    let scroller = row.parentElement!
    while (getComputedStyle(scroller).overflowY !== "auto") scroller = scroller.parentElement!
    return scroller.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
  }, text)
}

async function expectAppearedPinned(page: Page, text: string) {
  await expect
    .poll(
      async () => {
        const [frames, laterGaps] = [await readFrames(page), await readLaterGaps(page)]
        return frames.length > 0 && laterGaps.length >= 30
      },
      { timeout: 15000, message: "the arrival sampler should record the settled layout" }
    )
    .toBe(true)
  const [frames, laterGaps, finalGap] = [
    await readFrames(page),
    await readLaterGaps(page),
    await arrivalGapNow(page, text),
  ]
  expect(frames.length, "the arrival never laid out").toBeGreaterThan(0)
  const offBottom = frames.filter((f) => f.distance > AT_BOTTOM_PX)
  const misplaced = [frames[0].arrivalGap, ...laterGaps].filter((g) => g === null || Math.abs(g - finalGap) >= 1)
  expect({ misplaced, offBottom }, `Final arrival gap: ${finalGap}px`).toEqual({ misplaced: [], offBottom: [] })
}

async function expectPinnedArrival(page: Page, workspaceId: string, streamId: string) {
  const arrivalText = `arrival ${generateTestId()}`
  await page.evaluate(sampleArrival, { anchorText: "seed msg-040", arrivalText })
  await postMessage(page, workspaceId, streamId, arrivalText)
  await expect(page.getByRole("main").getByText(arrivalText).first()).toBeVisible({ timeout: 10000 })

  await expectAppearedPinned(page, arrivalText)
}

test("an arrival while pinned appears at full height without leaving the bottom", async ({ page }) => {
  const { workspaceId, streamId } = await openSeededChannel(page)
  await page.reload()
  await waitForSettledTail(page)

  await expectPinnedArrival(page, workspaceId, streamId)
})

test("an arrival while reading history moves nothing on screen", async ({ page }) => {
  const { workspaceId, streamId } = await openSeededChannel(page)
  await page.reload()
  await waitForSettledTail(page)

  const scroller = page.locator("main [data-suppress-pull-refresh]")
  await scroller.hover()
  const scrollStartedAt = await page.evaluate(() => Date.now())
  await page.mouse.wheel(0, -600)
  await waitForScrollIdle(page, "main [data-suppress-pull-refresh]")
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ workspaceId, streamId }) => {
            for (let index = 0; index < localStorage.length; index++) {
              const key = localStorage.key(index)
              if (!key?.endsWith(":timeline-anchors")) continue
              try {
                const anchors = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, { at?: unknown }>
                const anchor = anchors[`${workspaceId}/${streamId}`]
                if (typeof anchor?.at === "number") return anchor.at
              } catch {}
            }
            return 0
          },
          { workspaceId, streamId }
        ),
      { timeout: 10000, message: "the detached reading anchor should be saved after scrolling" }
    )
    .toBeGreaterThanOrEqual(scrollStartedAt)

  const anchorText = await page.evaluate(() => {
    const el = document.querySelector("main [data-suppress-pull-refresh]")!
    const top = el.getBoundingClientRect().top
    const rows = [...el.querySelectorAll<HTMLElement>("[data-event-id]")]
    const visible = rows.find((r) => r.getBoundingClientRect().top > top + 20)!
    return visible.textContent!.match(/seed msg-\d{3}/)![0]
  })
  const anchorTopNow = () =>
    page.evaluate((text) => {
      const el = document.querySelector("main [data-suppress-pull-refresh]")!
      const row = [...el.querySelectorAll<HTMLElement>("[data-event-id]")].find((r) => r.textContent?.includes(text))!
      return { anchorTop: Math.round(row.getBoundingClientRect().top * 10) / 10, scrollTop: el.scrollTop }
    }, anchorText)
  const before = await anchorTopNow()

  const arrivalText = `arrival ${generateTestId()}`
  await page.evaluate(sampleArrival, { anchorText, arrivalText })
  await postMessage(page, workspaceId, streamId, arrivalText)
  await expect(page.locator("main [data-suppress-pull-refresh]").getByText(arrivalText)).toBeAttached({
    timeout: 10000,
  })
  await expect
    .poll(
      async () => {
        const frames = await readFrames(page)
        return frames.length > 0 && frames[frames.length - 1]!.arrivalGap !== null
      },
      { timeout: 10000, message: "the history arrival should lay out its row" }
    )
    .toBe(true)
  const frames = await readFrames(page)

  expect(frames.length, "the arrival never laid out").toBeGreaterThan(0)
  const moved = frames.filter((f) => f.anchorTop !== before.anchorTop)
  expect({ moved, after: await anchorTopNow() }).toEqual({ moved: [], after: before })
})

test("your own send leaves the composer at once and appears pinned, keeping what you type meanwhile", async ({
  page,
}) => {
  await openSeededChannel(page)
  await page.reload()
  await waitForSettledTail(page)

  const text = `own send ${generateTestId()}`
  const editor = page.locator("[contenteditable='true']").first()
  await editor.click()
  await editor.pressSequentially(text)
  await page.evaluate(sampleArrival, { anchorText: "seed msg-040", arrivalText: text })
  await page.evaluate((text) => {
    const probe = window as unknown as { __composerInNextFrame: boolean | null }
    probe.__composerInNextFrame = null
    const composer = document.querySelector("[contenteditable='true']")!
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter") return
        requestAnimationFrame(() => (probe.__composerInNextFrame = composer.textContent?.includes(text) ?? false))
      },
      { capture: true, once: true }
    )
  }, text)
  await page.keyboard.press("Enter")
  await page.keyboard.type("still typing")

  await expect(page.getByRole("main").getByText(text).first()).toBeVisible({ timeout: 10000 })
  await expect(editor).toHaveText("still typing")
  await expect
    .poll(
      () => page.evaluate(() => (window as unknown as { __composerInNextFrame: boolean | null }).__composerInNextFrame),
      { timeout: 10000, message: "the composer should record its first frame after send" }
    )
    .not.toBeNull()
  expect(
    await page.evaluate(() => (window as unknown as { __composerInNextFrame: boolean | null }).__composerInNextFrame)
  ).toBe(false)
  await expectAppearedPinned(page, text)
})
