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
  await expect(page.getByRole("link", { name: `#${channelName}` })).toBeVisible({ timeout: 15_000 })
}

async function crumbToOpenChannel(page: Page, crumb: Locator) {
  const channelId = (await crumb.getAttribute("href"))!.match(/\/s\/([^/?]+)/)![1]
  const threadId = await crumb.locator("xpath=ancestor::*[@data-panel-tab][1]").getAttribute("data-panel-tab")
  await expectPaneFlash(page, channelId, () => crumb.click())
  await expect(page.locator(`[data-panel-tab="${threadId}"]`)).toBeVisible()
  return page.locator(`[data-panel-tab="${channelId}"]`)
}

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
    const channelName = `thread-reply-${testId}`
    await createThreadChannel(page, workspaceId, channelName)

    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    const parentMessage = `Parent message ${testId}`
    await page.keyboard.type(parentMessage)
    await page.keyboard.press("Meta+Enter")

    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: parentMessage }).first()
    await expect(messageContainer).toBeVisible({ timeout: 15_000 })
    await clickReplyInThread(messageContainer)

    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 15_000 })

    await expect(page.getByTestId("panel").getByText(parentMessage)).toBeVisible()

    const replyMessage = `Thread reply ${testId}`
    await sendPanelReply(page, replyMessage)

    await expect(page.getByText(/Start a new thread/)).not.toBeVisible({ timeout: 10000 })
    await expect(page.getByTestId("panel").getByText(replyMessage)).toBeVisible({ timeout: 10000 })

    await expect(page.getByText(/thread-test/i).last()).toBeVisible()
  })

  test("should show reply count in main stream after sending thread reply", async ({ page }) => {
    const channelName = `reply-count-${testId}`
    await createThreadChannel(page, workspaceId, channelName)

    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    const parentMessage = `Parent for count ${testId}`
    await page.keyboard.type(parentMessage)
    await page.keyboard.press("Meta+Enter")

    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: parentMessage }).first()
    await expect(messageContainer).toBeVisible({ timeout: 15_000 })

    await clickReplyInThread(messageContainer)

    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 15_000 })

    await sendPanelReply(page, `Reply one ${testId}`)
    await waitForRealThreadPanel(page)

    const returnToChannel = page
      .getByTestId("panel")
      .getByRole("navigation", { name: "breadcrumb" })
      .getByRole("link", { name: `#${channelName}` })
    await expect(returnToChannel).toBeVisible({ timeout: 15_000 })
    const channel = await crumbToOpenChannel(page, returnToChannel)

    const parentInStream = channel.locator(".message-item").filter({ hasText: parentMessage }).first()
    await expect(parentInStream).toContainText(parentMessage, { timeout: 10000 })
    await expect(parentInStream.getByRole("link", { name: /1 reply/i })).toBeVisible({ timeout: 45000 })
  })
})
