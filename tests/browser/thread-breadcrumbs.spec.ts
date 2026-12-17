import { test, expect } from "@playwright/test"
import {
  clickReplyInThread,
  createChannel,
  expectPaneFlash,
  generateTestId,
  getActivePanel,
  loginAndCreateWorkspace,
  sendPanelReply,
  waitForRealThreadPanel,
} from "./helpers"

test.describe("Thread Breadcrumbs", () => {
  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "breadcrumb")
  })

  test("should show ancestor chain in breadcrumbs and navigate via breadcrumb click", async ({ page }) => {
    test.setTimeout(90000)
    const testId = generateTestId()

    const channelName = `bc-nav-${testId}`
    await createChannel(page, channelName, { switchToAll: false })
    const channelId = page.url().match(/\/s\/([^/?]+)/)![1]

    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    const channelMessage = `BC nav test ${testId}`
    await page.keyboard.type(channelMessage)
    await page.keyboard.press("Meta+Enter")
    await expect(page.getByRole("main").locator(".message-item").getByText(channelMessage)).toBeVisible({
      timeout: 10000,
    })

    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: channelMessage }).first()
    await clickReplyInThread(messageContainer)
    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 15_000 })

    const breadcrumbNav = page.locator("nav[aria-label='breadcrumb']")
    await expect(breadcrumbNav.getByText(`#${channelName}`)).toBeVisible({ timeout: 15_000 })
    await expect(breadcrumbNav.getByText("New thread")).toBeVisible({ timeout: 15_000 })

    const level1Reply = `Level 1 reply ${testId}`
    await sendPanelReply(page, level1Reply)
    await expect(page.getByTestId("panel").getByText(level1Reply)).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(/Start a new thread/)).not.toBeVisible({ timeout: 15_000 })
    await waitForRealThreadPanel(page)

    await expect(breadcrumbNav.getByText(`#${channelName}`)).toBeVisible({ timeout: 15_000 })

    const level1Container = page.getByTestId("panel").locator(".message-item").filter({ hasText: level1Reply }).first()
    await clickReplyInThread(level1Container)
    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 15_000 })

    const level2Reply = `Level 2 reply ${testId}`
    await sendPanelReply(page, level2Reply)
    await expect(getActivePanel(page).getByText(level2Reply)).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(/Start a new thread/)).not.toBeVisible({ timeout: 15_000 })
    await waitForRealThreadPanel(page)

    const level2Id = await getActivePanel(page).getAttribute("data-panel-tab")
    await page.goto(`${new URL(page.url()).pathname.replace(/[^/]+$/, channelId)}?panel=${level2Id}`)
    await expect(page.getByTestId("panel").getByText(level2Reply)).toBeVisible({ timeout: 10000 })
    await expect(breadcrumbNav.getByText(`#${channelName}`)).toBeVisible({ timeout: 15_000 })

    const at = page.url()
    await expectPaneFlash(page, channelId, () =>
      breadcrumbNav
        .getByRole("link", { name: `#${channelName}` })
        .first()
        .click()
    )
    expect(page.url()).toBe(at)
    await expect(page.getByRole("main").getByText(channelMessage).first()).toBeVisible({ timeout: 15_000 })
  })
})
