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

interface ShownBoard {
  scrollTop: number
  cards: Record<string, number>
}

async function watchFirstFrames(page: Page): Promise<void> {
  await page.addInitScript((selector) => {
    const watch: { first: ShownBoard | null } = { first: null }
    ;(window as unknown as { __firstFrame: typeof watch }).__firstFrame = watch
    const read = (): ShownBoard | null => {
      const scroller = document.querySelector<HTMLElement>(selector)
      if (!scroller?.checkVisibility({ opacityProperty: true })) return null
      const screen = scroller.getBoundingClientRect()
      const cards = [...scroller.querySelectorAll("[data-board-card-header]")].flatMap((header) => {
        const card = header.parentElement!
        const { top, bottom } = card.getBoundingClientRect()
        const name = card.textContent?.match(/Card \d+\./)?.[0]
        return name && top < screen.bottom && bottom > screen.top ? [[name, top] as const] : []
      })
      return cards.length === 0 ? null : { scrollTop: scroller.scrollTop, cards: Object.fromEntries(cards) }
    }
    const sample = () => {
      requestAnimationFrame(sample)
      const shown = read()
      watch.first = shown && (watch.first ?? shown)
    }
    requestAnimationFrame(sample)
  }, SCROLLER)
}

async function firstFrame(page: Page): Promise<ShownBoard> {
  const read = () =>
    page.evaluate(() => (window as unknown as { __firstFrame: { first: ShownBoard | null } }).__firstFrame.first)
  await expect.poll(read, { timeout: 45_000 }).not.toBeNull()
  return (await read())!
}

async function topCard(page: Page): Promise<{ name: string; top: number }> {
  return page.locator(SCROLLER).evaluate((scroller) => {
    const { top: screenTop } = scroller.getBoundingClientRect()
    const [card] = [...scroller.querySelectorAll("[data-board-card-header]")]
      .map((header) => header.parentElement!)
      .map((element) => ({
        name: element.textContent?.match(/Card \d+\./)?.[0] ?? "",
        top: element.getBoundingClientRect().top,
      }))
      .filter(({ top }) => top >= screenTop)
      .sort((a, b) => a.top - b.top)
    return card
  })
}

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
      for (let n = 3; n <= 8; n++) {
        await send(mate.page, workspaceId, streamId, `Newcomer ${n}.`)
        await expect(count(n)).toBeVisible({ timeout: 20_000 })
      }
      expect(await topCardMoved(page)).toBeLessThanOrEqual(1)

      await count(8).click()
      await expect(count(8)).toBeHidden()
      await expect.poll(() => scrollTop(page)).toBe(0)
      await expect(board.getByText("Newcomer 8.")).toBeInViewport()
    })

    test("should come back to the card being read, with what arrived meanwhile above it", async ({ page, browser }) => {
      await watchFirstFrames(page)
      const { workspaceId, testId } = await loginAndCreateWorkspaceViaApi(page, "board-return")
      const streamId = await createChannelViaApi(page, workspaceId, `board-return-${testId}`, "public")
      const mate = await joinWorkspace(browser, workspaceId, "board-mate", testId)
      await devJoinStream(mate.page, workspaceId, streamId)
      for (let n = 1; n <= CARD_COUNT; n++) {
        await send(mate.page, workspaceId, streamId, `Card ${n}. ${"A line about the plan. ".repeat(20)}`)
      }
      const board = page.locator(SCROLLER)
      await page.goto(`/w/${workspaceId}/board?lens=all`)
      await expect(board.getByText(`Card ${CARD_COUNT}.`)).toBeVisible({ timeout: 45_000 })
      const expectSamePlace = async ({ name, top }: { name: string; top: number }) => {
        const shown = await firstFrame(page)
        expect(shown.scrollTop).toBeGreaterThan(0)
        expect(Math.abs(shown.cards[name] - top)).toBeLessThanOrEqual(1)
      }

      await scrollBoardTo(page, 0.5)
      const beforeReload = await topCard(page)
      await page.reload()
      await expectSamePlace(beforeReload)

      const beforeLeaving = await topCard(page)
      await page.goto(`/w/${workspaceId}/s/${streamId}`)
      await expect(page.getByTestId("main-pane").getByText(`Card ${CARD_COUNT}.`)).toBeVisible({ timeout: 45_000 })
      await send(mate.page, workspaceId, streamId, "Newcomer.")
      await expect(page.getByTestId("main-pane").getByText("Newcomer.")).toBeVisible({ timeout: 20_000 })
      await page.goBack()
      await expectSamePlace(beforeLeaving)
      await expect(page.getByRole("button", { name: "1 new" })).toBeVisible({ timeout: 20_000 })
      expect(Math.abs((await topCard(page)).top - beforeLeaving.top)).toBeLessThanOrEqual(1)
    })
  })
}
