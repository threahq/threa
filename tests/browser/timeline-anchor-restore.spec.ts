import { test, expect, type Page } from "@playwright/test"
import {
  loginAndCreateWorkspaceViaApi,
  createChannelViaApi,
  expandCollapsedSidebarSections,
  openPhoneSidebar,
  sendApiOk,
  waitForScrollIdle,
} from "./helpers"

test.describe.configure({ timeout: 120_000 })

const MESSAGE_COUNT = 55
const FAR_MESSAGE_COUNT = 100
const ROW_REGROUP_PX = 40

async function seedMessages(
  page: Page,
  workspaceId: string,
  streamId: string,
  count: number,
  prefix: string
): Promise<void> {
  for (let i = 1; i <= count; i++) {
    const data = {
      streamId,
      content: `${prefix} msg-${String(i).padStart(3, "0")}`,
      clientMessageId: crypto.randomUUID(),
    }
    await sendApiOk(() => page.request.post(`/api/workspaces/${workspaceId}/messages`, { data }), `Send message ${i}`)
  }

  const response = await page.request.get(
    `/api/workspaces/${workspaceId}/streams/${streamId}/events?type=message_created&limit=200`
  )
  expect(response.ok(), "list seeded messages").toBe(true)
  const { events } = (await response.json()) as {
    events: Array<{ sequence: string; payload?: { contentMarkdown?: string } }>
  }
  const labelsInSequenceOrder = [...events]
    .sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : 1))
    .map((event) => event.payload?.contentMarkdown?.match(/msg-(\d{3})/)?.[1])
    .filter((label) => label !== undefined)
  expect(labelsInSequenceOrder, "seeded rows must land in label order").toEqual(
    Array.from({ length: count }, (_, i) => String(i + 1).padStart(3, "0"))
  )
}

async function seedHistory(page: Page, workspaceId: string, streamId: string, count: number, prefix: string) {
  const post = (num: number) =>
    sendApiOk(
      () =>
        page.request.post(`/api/workspaces/${workspaceId}/messages`, {
          data: {
            streamId,
            content: `${prefix} msg-${String(num).padStart(3, "0")}`,
            clientMessageId: crypto.randomUUID(),
          },
        }),
      `Send message ${num}`
    )
  const BATCH = 8
  for (let start = 1; start < count; start += BATCH) {
    await Promise.all(Array.from({ length: Math.min(BATCH, count - start) }, (_, i) => post(start + i)))
  }
  await post(count)
}

function messageLocator(page: Page, prefix: string, num: number) {
  return page
    .getByRole("main")
    .locator(".message-item")
    .filter({ hasText: `${prefix} msg-${String(num).padStart(3, "0")}` })
    .first()
}

async function distanceFromBottom(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const el = document.querySelector("[data-suppress-pull-refresh]")
    if (!(el instanceof HTMLElement)) return null
    return el.scrollHeight - el.scrollTop - el.clientHeight
  })
}

async function waitForScrollRest(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const el = document.querySelector("[data-suppress-pull-refresh]") as HTMLElement
        let last = el.scrollTop
        const tick = () => {
          if (el.scrollTop === last) return resolve()
          last = el.scrollTop
          setTimeout(tick, 100)
        }
        setTimeout(tick, 100)
      })
  )
}

async function topVisibleMessageNum(page: Page, { startingInView = false } = {}): Promise<number | null> {
  return page.evaluate((startingInView) => {
    const scroller = document.querySelector("[data-suppress-pull-refresh]")
    if (!(scroller instanceof HTMLElement)) return null
    const sr = scroller.getBoundingClientRect()
    let best: { num: number; top: number } | null = null
    for (const row of scroller.querySelectorAll<HTMLElement>(".message-item")) {
      const rr = row.getBoundingClientRect()
      if (rr.bottom <= sr.top + 1 || rr.top >= sr.bottom) continue
      if (startingInView && rr.top < sr.top - 1) continue
      const match = row.innerText.match(/msg-(\d+)/)
      if (!match) continue
      if (!best || rr.top < best.top) best = { num: Number(match[1]), top: rr.top }
    }
    return best?.num ?? null
  }, startingInView)
}

interface Place {
  num: number
  top: number
}

function recordFirstPaints() {
  const state = window as unknown as { __firstPaint: Place[] | null; __rowsInView: () => Place[] }
  state.__firstPaint = null
  state.__rowsInView = () => {
    const scroller = document.querySelector("[data-stream-scroller]")
    if (!scroller || document.querySelector("[data-testid='settle-mask']")) return []
    const view = scroller.getBoundingClientRect()
    return Array.from(scroller.querySelectorAll<HTMLElement>(".message-item")).flatMap((row) => {
      const box = row.getBoundingClientRect()
      const top = box.top - view.top
      const match = row.innerText.match(/msg-(\d+)/)
      return match && box.bottom > view.top && top < view.height ? [{ num: Number(match[1]), top }] : []
    })
  }
  const sample = () => {
    requestAnimationFrame(sample)
    if (state.__firstPaint) return
    const rows = state.__rowsInView()
    if (rows.length > 0) state.__firstPaint = rows
  }
  requestAnimationFrame(sample)
}

const forgetFirstPaint = (page: Page) =>
  page.evaluate(() => {
    ;(window as unknown as { __firstPaint: null }).__firstPaint = null
  })

const rowsInView = (page: Page) =>
  page.evaluate(() => (window as unknown as { __rowsInView: () => Place[] }).__rowsInView())

async function pointAtTimeline(page: Page): Promise<void> {
  const box = await page.locator("[data-suppress-pull-refresh]").boundingBox()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 80)
}

async function readBackPast(page: Page, num: number): Promise<Place> {
  await pointAtTimeline(page)
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, -1200)
        await waitForScrollRest(page)
        return (await topVisibleMessageNum(page)) ?? Infinity
      },
      { timeout: 40000, message: `should read back past message ${num}` }
    )
    .toBeLessThan(num)
  await waitForScrollIdle(page, "[data-suppress-pull-refresh]", 30)
  const rowTheAppHolds = (await rowsInView(page)).find((row) => row.top >= -1)
  return rowTheAppHolds!
}

async function expectReopenedAt(page: Page, place: Place): Promise<Place> {
  const sameRow = (rows: Place[]) => rows.find((row) => row.num === place.num)
  const distanceMoved = (rows: Place[]) => Math.abs((sameRow(rows)?.top ?? Infinity) - place.top)
  const firstPaint = () => page.evaluate(() => (window as unknown as { __firstPaint: Place[] | null }).__firstPaint)
  await expect.poll(firstPaint, { timeout: 20000, message: "the stream should reopen" }).not.toBeNull()
  expect(distanceMoved((await firstPaint())!), "the row in the first paint").toBeLessThan(ROW_REGROUP_PX)
  await waitForScrollIdle(page, "[data-suppress-pull-refresh]", 40)
  const rows = await rowsInView(page)
  expect(distanceMoved(rows), "the row once settled").toBeLessThan(ROW_REGROUP_PX)
  return sameRow(rows)!
}

test.describe("Timeline anchor restore", () => {
  let testId: string
  let workspaceId: string

  test.beforeEach(async ({ page }) => {
    const result = await loginAndCreateWorkspaceViaApi(page, "anchor-restore")
    testId = result.testId
    workspaceId = result.workspaceId
  })

  test("reload lands on the detached reading position, not the tail, and holds it", async ({ page }) => {
    const channelName = `anchor-${testId}`
    const streamId = await createChannelViaApi(page, workspaceId, channelName, "public")

    await page.setViewportSize({ width: 1024, height: 400 })

    const prefix = `[${testId}]`

    await seedMessages(page, workspaceId, streamId, MESSAGE_COUNT, prefix)

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(messageLocator(page, prefix, MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })

    const scroller = page.locator("[data-suppress-pull-refresh]")
    const box = await scroller.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + 24)
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, -400)
          await waitForScrollRest(page)
          return await distanceFromBottom(page)
        },
        { timeout: 15000, message: "should detach well clear of the tail" }
      )
      .toBeGreaterThan(600)

    await waitForScrollIdle(page, "[data-suppress-pull-refresh]")
    const anchorNum = await topVisibleMessageNum(page)
    expect(anchorNum, "should have a message row at the top of the detached viewport").not.toBeNull()

    await page.reload()
    await expect(page.getByRole("main").locator(".message-item").first()).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 20000 })

    await expect
      .poll(async () => Math.abs(((await topVisibleMessageNum(page)) ?? -999) - anchorNum!), {
        timeout: 20000,
        message: "reload should land on the anchored row, not the tail",
      })
      .toBeLessThanOrEqual(1)
    expect(await distanceFromBottom(page), "should stay detached from the tail after the restore").toBeGreaterThan(400)

    const heldNum = await topVisibleMessageNum(page, { startingInView: true })
    expect(heldNum, "should have a message row starting inside the restored viewport").not.toBeNull()
    const rowBoxA = await messageLocator(page, prefix, heldNum!).boundingBox()
    expect(rowBoxA).not.toBeNull()
    const samples = await page.evaluate(
      () =>
        new Promise<Array<{ t: number; scrollTop: number; scrollHeight: number }>>((resolve) => {
          const el = document.querySelector("[data-suppress-pull-refresh]") as HTMLElement
          const out: Array<{ t: number; scrollTop: number; scrollHeight: number }> = []
          const start = performance.now()
          const tick = () => {
            out.push({
              t: Math.round(performance.now() - start),
              scrollTop: Math.round(el.scrollTop),
              scrollHeight: el.scrollHeight,
            })
            if (performance.now() - start >= 1000) resolve(out)
            else setTimeout(tick, 100)
          }
          tick()
        })
    )
    expect(
      Math.abs(((await topVisibleMessageNum(page)) ?? -999) - anchorNum!),
      `metrics during hold: ${JSON.stringify(samples)}`
    ).toBeLessThanOrEqual(1)
    const rowBoxB = await messageLocator(page, prefix, heldNum!).boundingBox()
    expect(rowBoxB).not.toBeNull()
    expect(Math.abs(rowBoxB!.y - rowBoxA!.y), `metrics during hold: ${JSON.stringify(samples)}`).toBeLessThanOrEqual(3)

    const readerRow = await page.evaluate(() => {
      const el = document.querySelector("[data-suppress-pull-refresh]") as HTMLElement
      el.scrollTop += 150
      return new Promise<{ num: number; top: number } | null>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const sr = el.getBoundingClientRect()
            const rows = el.querySelectorAll<HTMLElement>(".message-item")
            let reader: { num: number; top: number } | null = null
            for (const row of rows) {
              const top = row.getBoundingClientRect().top
              const match = row.innerText.match(/msg-(\d+)/)
              if (!match || top < sr.top - 1 || top >= sr.bottom) continue
              if (!reader || top < reader.top) reader = { num: Number(match[1]), top }
            }
            rows[rows.length - 1].style.paddingBottom = "120px"
            resolve(reader)
          })
        )
      )
    })
    expect(readerRow, "should have a message row starting inside the scrolled viewport").not.toBeNull()
    await waitForScrollIdle(page, "[data-suppress-pull-refresh]")
    const readerBox = await messageLocator(page, prefix, readerRow!.num).boundingBox()
    expect(readerBox).not.toBeNull()
    expect(
      Math.abs(readerBox!.y - readerRow!.top),
      "a content resize should leave the reader where they scrolled"
    ).toBeLessThanOrEqual(3)
  })

  test("reload while at the tail stays at the tail (no stale-anchor restore)", async ({ page }) => {
    const channelName = `anchor-tail-${testId}`
    const streamId = await createChannelViaApi(page, workspaceId, channelName, "public")
    await page.setViewportSize({ width: 1024, height: 400 })

    const prefix = `[${testId}]`

    await seedMessages(page, workspaceId, streamId, MESSAGE_COUNT, prefix)

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(messageLocator(page, prefix, MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 20000 })
    await expect
      .poll(() => distanceFromBottom(page), { timeout: 15000, message: "initial load should land at the tail" })
      .toBeLessThan(150)
    await waitForScrollIdle(page, "[data-suppress-pull-refresh]")
    await page.reload()
    await expect(messageLocator(page, prefix, MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })
    await expect
      .poll(() => distanceFromBottom(page), { timeout: 10000, message: "reload at the tail should land at the tail" })
      .toBeLessThan(150)
  })

  for (const viewport of [
    { name: "desktop", width: 1024, height: 500 },
    { name: "phone", width: 388, height: 854 },
  ]) {
    test(`a place far back in the history is where the stream reopens on ${viewport.name}`, async ({ page }) => {
      const streamId = await createChannelViaApi(page, workspaceId, `far-${testId}`, "public")
      const otherStreamId = await createChannelViaApi(page, workspaceId, `other-${testId}`, "public")
      const prefix = `[${testId}]`
      await seedHistory(page, workspaceId, streamId, FAR_MESSAGE_COUNT, prefix)
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await page.addInitScript(recordFirstPaints)

      await page.goto(`/w/${workspaceId}/s/${streamId}`)
      await expect(messageLocator(page, prefix, FAR_MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })
      await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 20000 })
      let place = await readBackPast(page, 40)

      await test.step("after a reload", async () => {
        await page.reload()
        place = await expectReopenedAt(page, place)

        const row = messageLocator(page, prefix, place.num)
        const messageId = await row.evaluate((el) => el.closest("[data-message-id]")?.getAttribute("data-message-id"))
        await sendApiOk(
          () =>
            page.request.post(`/api/workspaces/${workspaceId}/messages/${messageId}/reactions`, {
              data: { emoji: "👍" },
            }),
          "React to the message at the restored place"
        )
        await expect(row.getByRole("button", { name: "👍 1" })).toBeVisible({ timeout: 10000 })
      })

      await test.step("coming back from another stream", async () => {
        if (viewport.name === "phone") await openPhoneSidebar(page)
        await expandCollapsedSidebarSections(page)
        await page
          .getByRole("navigation", { name: "Sidebar navigation" })
          .locator(`a[href="/w/${workspaceId}/s/${otherStreamId}"]`)
          .first()
          .click()
        await expect(page).toHaveURL(new RegExp(otherStreamId))
        await expect(messageLocator(page, prefix, place.num)).toHaveCount(0)
        await forgetFirstPaint(page)
        await page.goBack()
        place = await expectReopenedAt(page, place)
      })

      await test.step("coming back from the stream's Board", async () => {
        const viewUrl = (view: "Board" | "Timeline") =>
          page.getByRole("group", { name: "Stream view" }).getByRole("link", { name: view })
        if (viewport.name === "phone") {
          await page.goto(`/w/${workspaceId}/s/${streamId}?board=${streamId}`)
        } else {
          await viewUrl("Board").click()
        }
        await expect(page.locator("[data-stream-scroller]")).toHaveCount(0)
        await forgetFirstPaint(page)
        if (viewport.name === "phone") await page.goBack()
        else await viewUrl("Timeline").click()
        await expectReopenedAt(page, place)
      })

      await test.step("reading on to the end is live again", async () => {
        await pointAtTimeline(page)
        await expect
          .poll(
            async () => {
              await page.mouse.wheel(0, 3000)
              await waitForScrollRest(page)
              if (!(await messageLocator(page, prefix, FAR_MESSAGE_COUNT).isVisible())) return false
              return (await distanceFromBottom(page))! < 5
            },
            { timeout: 30000, message: "should read down to the newest message" }
          )
          .toBe(true)
        await sendApiOk(
          () =>
            page.request.post(`/api/workspaces/${workspaceId}/messages`, {
              data: { streamId, content: `${prefix} msg-999`, clientMessageId: crypto.randomUUID() },
            }),
          "Send a message after returning to the end"
        )
        await expect(messageLocator(page, prefix, 999)).toBeInViewport({ timeout: 10000 })
      })
    })
  }

  test("jumping to the latest message leaves the reopened place, and a place that never loads opens at the latest", async ({
    page,
  }) => {
    const streamId = await createChannelViaApi(page, workspaceId, `lost-${testId}`, "public")
    const prefix = `[${testId}]`
    await seedHistory(page, workspaceId, streamId, FAR_MESSAGE_COUNT, prefix)
    await page.setViewportSize({ width: 1024, height: 500 })
    await page.addInitScript(recordFirstPaints)

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(messageLocator(page, prefix, FAR_MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 20000 })
    const place = await readBackPast(page, 40)
    await page.reload()
    await expectReopenedAt(page, place)

    await page.getByRole("button", { name: "Jump to latest" }).click()
    await expect(messageLocator(page, prefix, FAR_MESSAGE_COUNT)).toBeInViewport({ timeout: 10000 })

    await readBackPast(page, 40)
    let asked = false
    await page.route("**/events/around*", () => {
      asked = true
    })
    await page.reload()
    await expect(messageLocator(page, prefix, FAR_MESSAGE_COUNT)).toBeInViewport({ timeout: 20000 })
    await expect(page.getByTestId("settle-mask")).toHaveCount(0)
    expect(asked, "the stream should have asked for the history around the place").toBe(true)
    await page.unrouteAll({ behavior: "ignoreErrors" })
  })
})
