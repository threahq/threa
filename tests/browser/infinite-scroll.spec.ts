import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, expectApiOk, waitForScrollIdle } from "./helpers"

test.describe.configure({ timeout: 90_000 })

async function seedMessages(
  page: Page,
  workspaceId: string,
  streamId: string,
  count: number,
  prefix: string
): Promise<void> {
  const BATCH_SIZE = 5
  for (let start = 1; start <= count; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE - 1, count)
    const promises: Promise<void>[] = []
    for (let i = start; i <= end; i++) {
      promises.push(
        page.request
          .post(`/api/workspaces/${workspaceId}/messages`, {
            data: { streamId, content: `${prefix} msg-${String(i).padStart(3, "0")}` },
          })
          .then((r) => expectApiOk(r, `Send message ${i}`))
      )
    }
    await Promise.all(promises)
  }
}

function extractIds(page: Page): { workspaceId: string; streamId: string } {
  const url = page.url()
  const workspaceMatch = url.match(/\/w\/([^/]+)/)
  const streamMatch = url.match(/\/s\/([^/?]+)/)
  if (!workspaceMatch || !streamMatch) {
    throw new Error(`Could not extract IDs from URL: ${url}`)
  }
  return { workspaceId: workspaceMatch[1], streamId: streamMatch[1] }
}

function messageLocator(page: Page, prefix: string, num: number) {
  return page
    .getByRole("main")
    .locator(".message-item")
    .filter({ hasText: `${prefix} msg-${String(num).padStart(3, "0")}` })
    .first()
}

async function scrollToTop(page: Page): Promise<void> {
  const scroller = page.locator("[data-suppress-pull-refresh]")
  const isScrollable = await page
    .waitForFunction(
      () => {
        const container = document.querySelector("[data-suppress-pull-refresh]")
        return container instanceof HTMLElement && container.scrollHeight > container.clientHeight
      },
      undefined,
      { timeout: 15_000 }
    )
    .then(() => true)
    .catch(() => false)

  if (!isScrollable) return

  await page.evaluate(() => {
    const container = document.querySelector("[data-suppress-pull-refresh]")
    if (container instanceof HTMLElement) container.scrollTop = container.scrollHeight
  })
  await waitForScrollIdle(page, "[data-suppress-pull-refresh]", 3)

  const box = await scroller.boundingBox()
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + 24)
  }
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, -4000)
    await waitForScrollIdle(page, "[data-suppress-pull-refresh]", 3)
  }
}

test.describe("Infinite Scroll", () => {
  const MESSAGE_COUNT = 55
  let testId: string

  test.beforeEach(async ({ page }) => {
    const result = await loginAndCreateWorkspace(page, "scroll-test")
    testId = result.testId
  })

  test("should load older messages when scrolling to the top", async ({ page }) => {
    const PAGED_MESSAGE_COUNT = 51
    const channelName = `scroll-older-${testId}`
    await createChannel(page, channelName)

    await page.setViewportSize({ width: 1024, height: 400 })

    const { workspaceId, streamId } = extractIds(page)
    const prefix = `[${testId}]`
    const oldestMessage = messageLocator(page, prefix, 1)

    await page.goto(`/w/${workspaceId}/drafts`)
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/drafts`))

    await seedMessages(page, workspaceId, streamId, PAGED_MESSAGE_COUNT, prefix)

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(page.getByRole("main").locator(".message-item").first()).toBeVisible({ timeout: 20000 })
    await page.reload()

    await expect(page.getByRole("main").locator(".message-item").first()).toBeVisible({ timeout: 20000 })

    await expect(oldestMessage).toHaveCount(0)

    await expect
      .poll(
        async () => {
          await scrollToTop(page)
          return await oldestMessage.count()
        },
        {
          timeout: 30000,
          message: "should render older messages after repeated scrolls to the top",
        }
      )
      .toBeGreaterThan(0)
  })

  test("should show 'Jump to latest' when scrolled far from bottom and hide when scrolled back", async ({ page }) => {
    const channelName = `scroll-jump-${testId}`
    await createChannel(page, channelName)

    await page.setViewportSize({ width: 1024, height: 400 })

    const { workspaceId, streamId } = extractIds(page)
    const prefix = `[${testId}]`

    await seedMessages(page, workspaceId, streamId, MESSAGE_COUNT, prefix)

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(messageLocator(page, prefix, MESSAGE_COUNT)).toBeVisible({ timeout: 20000 })

    const jumpButton = page.getByRole("button", { name: "Jump to latest" })
    await expect(jumpButton).not.toBeVisible({ timeout: 15000 })

    await expect
      .poll(
        async () => {
          await scrollToTop(page)
          return await jumpButton.isVisible()
        },
        {
          timeout: 15000,
          message: "should show jump-to-latest after scrolling far from the bottom",
        }
      )
      .toBe(true)

    await jumpButton.click()

    await expect(jumpButton).not.toBeVisible({ timeout: 10000 })

    await expect(messageLocator(page, prefix, MESSAGE_COUNT)).toBeVisible({ timeout: 15_000 })
  })
})
