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

/**
 * Tests for thread breadcrumb display, navigation, and sidebar context.
 *
 * Covers:
 * - Breadcrumb ancestor chain renders correctly in thread panels (a lone
 *   panel; with two or more tabs the tab row stands in for breadcrumbs)
 * - Navigation via breadcrumb links works (up-chevron was removed)
 * - Sidebar shows thread root context suffix (e.g., "· #general")
 */

test.describe("Thread Breadcrumbs", () => {
  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "breadcrumb")
  })

  test("should show ancestor chain in breadcrumbs and navigate via breadcrumb click", async ({ page }) => {
    test.setTimeout(90000)
    const testId = generateTestId()

    // Create a channel
    const channelName = `bc-nav-${testId}`
    await createChannel(page, channelName, { switchToAll: false })
    const channelId = page.url().match(/\/s\/([^/?]+)/)![1]

    // Post a message in the channel
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    const channelMessage = `BC nav test ${testId}`
    await page.keyboard.type(channelMessage)
    await page.keyboard.press("Meta+Enter")
    await expect(page.getByRole("main").locator(".message-item").getByText(channelMessage)).toBeVisible({
      timeout: 10000,
    })

    // Create a first-level thread
    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: channelMessage }).first()
    await clickReplyInThread(messageContainer)
    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 3000 })

    // Draft breadcrumbs should show the channel as ancestor and "New thread" as current
    const breadcrumbNav = page.locator("nav[aria-label='breadcrumb']")
    await expect(breadcrumbNav.getByText(`#${channelName}`)).toBeVisible({ timeout: 5000 })
    await expect(breadcrumbNav.getByText("New thread")).toBeVisible({ timeout: 3000 })

    // Send thread reply to create the thread
    const level1Reply = `Level 1 reply ${testId}`
    await sendPanelReply(page, level1Reply)
    await expect(page.getByTestId("panel").getByText(level1Reply)).toBeVisible({ timeout: 5000 })
    await expect(page.getByText(/Start a new thread/)).not.toBeVisible({ timeout: 3000 })
    await waitForRealThreadPanel(page)

    // After thread creation, breadcrumbs should still show the channel
    await expect(breadcrumbNav.getByText(`#${channelName}`)).toBeVisible({ timeout: 5000 })

    // Create a second-level nested thread: it opens beside its parent
    const level1Container = page.getByTestId("panel").locator(".message-item").filter({ hasText: level1Reply }).first()
    await clickReplyInThread(level1Container)
    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 3000 })

    // Send nested thread reply
    const level2Reply = `Level 2 reply ${testId}`
    await sendPanelReply(page, level2Reply)
    await expect(getActivePanel(page).getByText(level2Reply)).toBeVisible({ timeout: 5000 })
    await expect(page.getByText(/Start a new thread/)).not.toBeVisible({ timeout: 3000 })
    await waitForRealThreadPanel(page)

    // Open the nested thread as the lone panel: its breadcrumbs lead back to the channel
    const level2Id = await getActivePanel(page).getAttribute("data-panel-tab")
    await page.goto(`${new URL(page.url()).pathname.replace(/[^/]+$/, channelId)}?panel=${level2Id}`)
    await expect(page.getByTestId("panel").getByText(level2Reply)).toBeVisible({ timeout: 10000 })
    await expect(breadcrumbNav.getByText(`#${channelName}`)).toBeVisible({ timeout: 5000 })

    // The channel crumb names the channel already on show beside the thread: it flashes, and nothing moves.
    const at = page.url()
    await expectPaneFlash(page, channelId, () =>
      breadcrumbNav
        .getByRole("link", { name: `#${channelName}` })
        .first()
        .click()
    )
    expect(page.url()).toBe(at)
    await expect(page.getByRole("main").getByText(channelMessage).first()).toBeVisible({ timeout: 3000 })
  })
})
