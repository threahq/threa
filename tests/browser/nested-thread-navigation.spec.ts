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

const openPanelIds = (page: Page) =>
  page.getByTestId("panel").evaluateAll((panes) => panes.map((pane) => pane.getAttribute("data-panel-tab")!))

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

    const channelName = `nested-breadcrumb-${testId}`
    await createChannel(page, channelName)

    const channelMessage = `Channel message ${testId}`
    await sendChannelMessageViaApi(page, channelMessage)

    await expect(
      page.getByRole("main").locator(".message-item").filter({ hasText: channelMessage }).first()
    ).toBeVisible({
      timeout: 15_000,
    })

    const messageContainer = page.getByRole("main").locator(".message-item").filter({ hasText: channelMessage }).first()
    await clickReplyInThread(messageContainer)

    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 15_000 })

    const firstReply = `First level reply ${testId}`
    await sendPanelReply(page, firstReply)

    await expect(page.getByTestId("panel").getByText(firstReply)).toBeVisible({ timeout: 15_000 })

    await waitForRealThreadPanel(page)
    const [parentThreadId] = await openPanelIds(page)

    const firstReplyContainer = page
      .getByTestId("panel")
      .locator(".message-item")
      .filter({ hasText: firstReply })
      .first()
    await clickReplyInThread(firstReplyContainer)

    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 15_000 })

    const nestedReply = `Nested thread reply ${testId}`
    await sendPanelReply(page, nestedReply)

    await expect(getActivePanel(page).getByText(nestedReply)).toBeVisible({ timeout: 15_000 })

    await waitForRealThreadPanel(page)

    await bringToFront(page, parentThreadId)

    await expect(getActivePanel(page).getByText(firstReply).first()).toBeVisible({ timeout: 15_000 })

    const firstReplyInPanel = getActivePanel(page).locator(".message-item").filter({ hasText: firstReply }).first()
    await expect(firstReplyInPanel).toContainText(/1 reply/i, { timeout: 45000 })
  })
})
