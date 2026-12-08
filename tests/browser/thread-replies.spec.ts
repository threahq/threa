import { test, expect, type Locator, type Page } from "@playwright/test"
import {
  clickReplyInThread,
  createChannelViaApi,
  expectPaneFlash,
  loginAndCreateWorkspaceViaApi,
  sendPanelReply,
  waitForRealThreadPanel,
} from "./helpers"

async function createThreadChannel(page: Page, workspaceId: string, channelName: string): Promise<void> {
  const channelId = await createChannelViaApi(page, workspaceId, channelName, "public")
  await page.goto(`/w/${workspaceId}/s/${channelId}`)
  await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 20000 })
  await expect(page.getByRole("link", { name: `#${channelName}` })).toBeVisible({ timeout: 5000 })
}

/** A thread's channel crumb names the channel already on show beside it: that pane flashes, and the thread stays.
 *  Returns the channel's pane, whose timeline holds the parent (the thread's pane shows it too). */
async function crumbToOpenChannel(page: Page, crumb: Locator) {
  const channelId = (await crumb.getAttribute("href"))!.match(/\/s\/([^/?]+)/)![1]
  const threadId = await crumb.locator("xpath=ancestor::*[@data-panel-tab][1]").getAttribute("data-panel-tab")
  await expectPaneFlash(page, channelId, () => crumb.click())
  await expect(page.locator(`[data-panel-tab="${threadId}"]`)).toBeVisible()
  return page.locator(`[data-panel-tab="${channelId}"]`)
}

/**
 * Tests for thread reply functionality.
 *
 * Tests:
 * 1. Can send a reply in a thread
 * 2. Reply appears in thread panel
 * 3. Thread indicator shows reply count in main stream
 * 4. Can send multiple replies in a thread
 */

test.describe("Thread Replies", () => {
  test.setTimeout(90000)

  let testId: string
  let workspaceId: string

  test.beforeEach(async ({ page }) => {
    const result = await loginAndCreateWorkspaceViaApi(page, "thread-test")
    testId = result.testId
    workspaceId = result.workspaceId
  })

  test("should send a reply in a thread", async ({ page }) => {
    // Create a channel
    const channelName = `thread-reply-${testId}`
    await createThreadChannel(page, workspaceId, channelName)

    // Send a parent message in the channel
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    const parentMessage = `Parent message ${testId}`
    await page.keyboard.type(parentMessage)
    await page.keyboard.press("Meta+Enter")

    // Wait for the message to be sent and appear
    // Scope to .message-item to avoid matching sidebar preview text
    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: parentMessage }).first()
    await expect(messageContainer).toBeVisible({ timeout: 5000 })
    await clickReplyInThread(messageContainer)

    // Wait for thread panel to open - should see "Start a new thread" text
    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 3000 })

    // Verify parent message is visible in the thread panel
    await expect(page.getByTestId("panel").getByText(parentMessage)).toBeVisible()

    // Type a reply in the thread editor (use last editor since there are two now)
    const replyMessage = `Thread reply ${testId}`
    await sendPanelReply(page, replyMessage)

    // Verify the reply appears in the thread panel (scope to panel to avoid sidebar match)
    await expect(page.getByText(/Start a new thread/)).not.toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId("panel").getByText(replyMessage)).toBeVisible({ timeout: 10000 })

    // Verify author name appears with the reply (use last instance since it's in the panel)
    await expect(page.getByText(/thread-test/i).last()).toBeVisible()
  })

  test("should show reply count in main stream after sending thread reply", async ({ page }) => {
    // Create a channel
    const channelName = `reply-count-${testId}`
    await createThreadChannel(page, workspaceId, channelName)

    // Send a parent message
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    const parentMessage = `Parent for count ${testId}`
    await page.keyboard.type(parentMessage)
    await page.keyboard.press("Meta+Enter")

    // Scope to .message-item to avoid matching sidebar preview text
    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: parentMessage }).first()
    await expect(messageContainer).toBeVisible({ timeout: 5000 })

    // Open thread panel
    await clickReplyInThread(messageContainer)

    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 3000 })

    // Send a reply
    await sendPanelReply(page, `Reply one ${testId}`)
    await waitForRealThreadPanel(page)

    const returnToChannel = page
      .getByTestId("panel")
      .getByRole("navigation", { name: "breadcrumb" })
      .getByRole("link", { name: `#${channelName}` })
    await expect(returnToChannel).toBeVisible({ timeout: 5000 })
    const channel = await crumbToOpenChannel(page, returnToChannel)

    // Verify thread indicator shows "1 reply" on the parent message
    const parentInStream = channel.locator(".message-item").filter({ hasText: parentMessage }).first()
    await expect(parentInStream).toContainText(parentMessage, { timeout: 10000 })
    await expect(parentInStream.getByRole("link", { name: /1 reply/i })).toBeVisible({ timeout: 45000 })
  })
})
