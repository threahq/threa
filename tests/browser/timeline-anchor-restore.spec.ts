import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspaceViaApi, createChannelViaApi, sendApiOk } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const MESSAGE_COUNT = 55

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

test.describe("Timeline anchor restore", () => {
  let testId: string
  let workspaceId: string

  test.beforeEach(async ({ page }) => {
    const result = await loginAndCreateWorkspaceViaApi(page, "anchor-restore")
    testId = result.testId
    workspaceId = result.workspaceId
  })

  for (const trial of [1, 2, 3, 4, 5, 6]) {
    test(`reload lands on the detached reading position, not the tail, and holds it (trial ${trial})`, async ({
      page,
    }) => {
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

      await page.waitForTimeout(500)
      const anchorNum = await topVisibleMessageNum(page)
      expect(anchorNum, "should have a message row at the top of the detached viewport").not.toBeNull()

      await page.addInitScript(() => {
        ;(window as unknown as { __anchorDebug: unknown[] }).__anchorDebug = []
      })
      await page.reload()
      await expect(page.getByRole("main").locator(".message-item").first()).toBeVisible({ timeout: 20000 })
      await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 20000 })

      await expect
        .poll(async () => Math.abs(((await topVisibleMessageNum(page)) ?? -999) - anchorNum!), {
          timeout: 20000,
          message: "reload should land on the anchored row, not the tail",
        })
        .toBeLessThanOrEqual(1)
      expect(await distanceFromBottom(page), "should stay detached from the tail after the restore").toBeGreaterThan(
        400
      )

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
      const debug = await page.evaluate(() => (window as unknown as { __anchorDebug?: unknown[] }).__anchorDebug)
      expect(Array.isArray(debug) && debug.length > 0, "anchor debug buffer should be recording").toBe(true)
      expect(
        Math.abs(rowBoxB!.y - rowBoxA!.y),
        `metrics during hold: ${JSON.stringify(samples)}\ndebug: ${JSON.stringify(debug)}`
      ).toBeLessThanOrEqual(3)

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
      await page.waitForTimeout(400)
      const readerBox = await messageLocator(page, prefix, readerRow!.num).boundingBox()
      expect(readerBox).not.toBeNull()
      expect(
        Math.abs(readerBox!.y - readerRow!.top),
        "a content resize should leave the reader where they scrolled"
      ).toBeLessThanOrEqual(3)
    })
  }

  test("reload while at the tail stays at the tail (no stale-anchor restore)", async ({ page }) => {
    const channelName = `anchor-tail-${testId}`
    const streamId = await createChannelViaApi(page, workspaceId, channelName, "public")
    await page.setViewportSize({ width: 1024, height: 400 })

    const prefix = `[${testId}]`

    await seedMessages(page, workspaceId, streamId, MESSAGE_COUNT, prefix)

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(messageLocator(page, prefix, MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })

    await page.waitForTimeout(500)
    await page.reload()
    await expect(messageLocator(page, prefix, MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })
    await expect
      .poll(() => distanceFromBottom(page), { timeout: 10000, message: "reload at the tail should land at the tail" })
      .toBeLessThan(150)
  })
})
