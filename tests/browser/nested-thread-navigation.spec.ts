import { test, expect, type Page } from "@playwright/test"
import {
  clickReplyInThread,
  createChannel,
  expectApiOk,
  generateTestId,
  getActivePanel,
  loginAndCreateWorkspace,
  sendPanelReply,
  waitForRealThreadPanel,
} from "./helpers"

/**
 * Tests for nested thread navigation and bootstrapping.
 *
 * These tests verify that when navigating between thread levels,
 * the thread state is properly bootstrapped with correct reply counts.
 *
 * Critical bug: Navigating back to parent threads or reopening threads does
 * not properly show nested thread reply counts.
 *
 * A nested thread opens as a second panel tab beside its parent, so "back" is
 * the parent's tab, and assertions after that point scope to the tab on show.
 */

const openPanelIds = (page: Page) =>
  page.getByTestId("panel").evaluateAll((panes) => panes.map((pane) => pane.getAttribute("data-panel-tab")!))

/** Brings an open thread's pane to the front. A nested thread opens beside its
 *  parent, so the parent is still on show and working in its composer takes it. */
async function bringToFront(page: Page, threadId: string): Promise<void> {
  await page.locator(`[data-panel-tab="${threadId}"] [contenteditable="true"]`).last().click()
  await expect(getActivePanel(page)).toHaveAttribute("data-panel-tab", threadId)
}

test.describe("Nested Thread Navigation", () => {
  async function sendChannelMessageViaApi(page: Page, text: string): Promise<void> {
    const match = page.url().match(/\/w\/([^/]+)\/s\/([^/?]+)/)
    expect(match).toBeTruthy()
    const [, workspaceId, streamId] = match!

    const response = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
      data: {
        streamId,
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        contentMarkdown: text,
      },
    })
    await expectApiOk(response, `Create stream message: ${text}`)
  }

  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "nested-thread")
  })

  test("should show nested thread reply count when the parent thread's pane comes back to the front", async ({
    page,
  }) => {
    test.setTimeout(90000)
    const testId = generateTestId()

    // Create a channel (creating navigates to it)
    const channelName = `nested-breadcrumb-${testId}`
    await createChannel(page, channelName)

    // Post a message in the channel
    const channelMessage = `Channel message ${testId}`
    await sendChannelMessageViaApi(page, channelMessage)

    await expect(
      page.getByRole("main").locator(".message-item").filter({ hasText: channelMessage }).first()
    ).toBeVisible({
      timeout: 5000,
    })

    // Start a first-level thread by replying to the channel message
    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: channelMessage }).first()
    await clickReplyInThread(messageContainer)

    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 3000 })

    // Send first-level thread reply
    const firstReply = `First level reply ${testId}`
    await sendPanelReply(page, firstReply)

    // Scope to thread panel to avoid matching hidden sidebar/breadcrumb text
    await expect(page.getByTestId("panel").getByText(firstReply)).toBeVisible({ timeout: 5000 })

    // Wait for thread to be created (draft transitions to real thread)
    await waitForRealThreadPanel(page)
    const [parentThreadId] = await openPanelIds(page)

    // Now reply to the first-level thread reply to create a nested (second-level) thread
    const firstReplyContainer = page
      .getByTestId("panel")
      .locator(".message-item")
      .filter({ hasText: firstReply })
      .first()
    await clickReplyInThread(firstReplyContainer)

    // Wait for nested thread draft panel to appear
    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 3000 })

    // Send nested thread reply
    const nestedReply = `Nested thread reply ${testId}`
    await sendPanelReply(page, nestedReply)

    await expect(getActivePanel(page).getByText(nestedReply)).toBeVisible({ timeout: 5000 })

    // Wait for nested thread to be created
    await waitForRealThreadPanel(page)

    // Bring the first-level thread, still on show beside the nested one, to the front
    await bringToFront(page, parentThreadId)

    // Verify we're back in the first-level thread by checking for the firstReply message
    await expect(getActivePanel(page).getByText(firstReply).first()).toBeVisible({ timeout: 5000 })

    // CRITICAL: The firstReply message should show as having 1 reply (the nested thread)
    const firstReplyInPanel = getActivePanel(page).locator(".message-item").filter({ hasText: firstReply }).first()
    await expect(firstReplyInPanel).toContainText(/1 reply/i, { timeout: 45000 })
  })
})
