import { expect, test, type Page } from "@playwright/test"
import {
  createChannelViaApi,
  devJoinStream,
  expectApiOk,
  joinWorkspace,
  loginAndCreateWorkspaceViaApi,
  waitForScrollIdle,
} from "./helpers"

test.describe.configure({ timeout: 120_000 })

const SCROLLER = "[data-board-scroll-viewport]"
const CARD_COUNT = 12

async function send(
  page: Page,
  workspaceId: string,
  streamId: string,
  content: string,
  conversationId?: string
): Promise<string | undefined> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
    data: {
      streamId,
      content,
      conversation: conversationId ? { intent: "existing", conversationId } : { intent: "new" },
    },
  })
  await expectApiOk(response, "Send message")
  return ((await response.json()) as { conversationId?: string }).conversationId
}

async function watchTopCard(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const scroller = document.querySelector<HTMLElement>(selector)!
    const screen = scroller.getBoundingClientRect()
    const card = [...scroller.querySelectorAll("[data-board-card-header]")]
      .map((header) => header.parentElement!)
      .map((element) => ({ element, top: element.getBoundingClientRect().top }))
      .filter(({ top }) => top >= screen.top && top < screen.bottom)
      .sort((a, b) => a.top - b.top)[0]
    if (!card) throw new Error("No card on screen")
    const watch = { moved: 0 }
    ;(window as unknown as { __topCard: typeof watch }).__topCard = watch
    const sample = () => {
      const top = card.element.isConnected ? card.element.getBoundingClientRect().top : Infinity
      watch.moved = Math.max(watch.moved, Math.abs(top - card.top))
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }, SCROLLER)
}

const topCardMoved = (page: Page) =>
  page.evaluate(() => (window as unknown as { __topCard: { moved: number } }).__topCard.moved)

const scrollTop = (page: Page) => page.locator(SCROLLER).evaluate((scroller) => scroller.scrollTop)

async function scrollBoardTo(page: Page, share: number) {
  await page.locator(SCROLLER).evaluate((scroller, share) => {
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * share
  }, share)
  await waitForScrollIdle(page, SCROLLER)
}

for (const device of [
  { name: "a desktop", use: { viewport: { width: 1280, height: 800 } } },
  { name: "a phone", use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
]) {
  test.describe(`Board on ${device.name}`, () => {
    test.use({ ...device.use, serviceWorkers: "block" })

    test("should keep the card being read in place while new activity joins above it", async ({ page, browser }) => {
      const { workspaceId, testId } = await loginAndCreateWorkspaceViaApi(page, "board-place")
      const streamId = await createChannelViaApi(page, workspaceId, `board-place-${testId}`, "public")
      const mate = await joinWorkspace(browser, workspaceId, "board-mate", testId)
      await devJoinStream(mate.page, workspaceId, streamId)
      const card = (n: number) => `Card ${n}. ${"A line about the plan. ".repeat(20)}`
      const oldest = await send(mate.page, workspaceId, streamId, card(1))
      for (let n = 2; n <= CARD_COUNT; n++) await send(mate.page, workspaceId, streamId, card(n))
      const board = page.locator(SCROLLER)
      await page.goto(`/w/${workspaceId}/board?lens=all`)
      await expect(board.getByText(`Card ${CARD_COUNT}.`)).toBeVisible({ timeout: 45_000 })
      const count = (n: number) => page.getByRole("button", { name: `${n} new` })

      await scrollBoardTo(page, 0)
      await watchTopCard(page)
      await send(mate.page, workspaceId, streamId, "Newcomer one.")
      await expect(count(1)).toBeVisible({ timeout: 20_000 })
      expect(await topCardMoved(page)).toBeLessThanOrEqual(1)

      await scrollBoardTo(page, 0)
      await expect(count(1)).toBeHidden()
      await scrollBoardTo(page, 0.5)
      await watchTopCard(page)
      await send(mate.page, workspaceId, streamId, "Newcomer two.")
      await send(mate.page, workspaceId, streamId, "A late reply.", oldest)
      await expect(count(2)).toBeVisible({ timeout: 20_000 })
      expect(await topCardMoved(page)).toBeLessThanOrEqual(1)

      await count(2).click()
      await expect(count(2)).toBeHidden()
      await expect.poll(() => scrollTop(page)).toBe(0)
      await expect(board.getByText("A late reply.")).toBeInViewport()
    })
  })
}
