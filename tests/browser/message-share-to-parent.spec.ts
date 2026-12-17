import { test, expect, type Locator, type Page } from "@playwright/test"
import {
  clickReplyInThread,
  createChannel,
  expectApiOk,
  generateTestId,
  loginAndCreateWorkspace,
  sendPanelReply,
  waitForRealThreadPanel,
} from "./helpers"

async function sendChannelMessageViaApi(page: Page, text: string): Promise<string> {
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
  const body = (await response.json()) as { message?: { id: string }; id?: string }
  return body.message?.id ?? body.id ?? ""
}

function mainMessageRow(page: Page, text: string): Locator {
  return page.getByRole("main").locator("[data-message-id]").filter({ hasText: text }).first()
}

function panelMessageRow(page: Page, text: string): Locator {
  return page.getByTestId("panel").locator("[data-message-id]").filter({ hasText: text }).first()
}

async function openRowContextMenu(row: Locator): Promise<void> {
  await row.hover()
  await row.getByRole("button", { name: /message actions/i }).click()
}

async function setUpSharedPointer(
  page: Page,
  opts: { channelName: string; threadText: string }
): Promise<{ workspaceId: string; channelStreamId: string; threadMessageId: string }> {
  await createChannel(page, opts.channelName, { switchToAll: false })

  const parentText = `Parent ${generateTestId()}`
  await sendChannelMessageViaApi(page, parentText)

  const parentRow = mainMessageRow(page, parentText)
  await expect(parentRow).toBeVisible()
  await clickReplyInThread(parentRow)

  await sendPanelReply(page, opts.threadText)
  await waitForRealThreadPanel(page)

  const threadRow = panelMessageRow(page, opts.threadText)
  await expect(threadRow).toBeVisible()
  await expect(threadRow).not.toHaveAttribute("data-message-id", /^temp_/)
  const threadMessageId = (await threadRow.getAttribute("data-message-id")) ?? ""
  expect(threadMessageId, "thread reply should expose data-message-id").not.toBe("")

  await openRowContextMenu(threadRow)
  await page.getByLabel("Other share").click()
  const shareEntry = page.getByRole("menuitem", { name: new RegExp(`share to #?${opts.channelName}`, "i") })
  await expect(shareEntry).toBeVisible()
  const historyBefore = await page.evaluate(() => history.length)
  await shareEntry.click()

  const composer = page.getByTestId("main-pane").locator("[contenteditable='true']")
  await expect(composer).toBeVisible()
  await expect(composer.locator("[data-type='shared-message']")).toHaveCount(1)
  await expect(page).toHaveURL(/\/s\/[^/?]+\?panel=/)
  expect(await page.evaluate(() => history.length)).toBe(historyBefore)
  await composer.focus()
  await page.keyboard.press("Enter")

  const pointerRow = page
    .getByRole("main")
    .locator("[data-message-id]")
    .filter({ has: page.locator("[data-type='shared-message']").filter({ hasText: new RegExp(opts.threadText) }) })
    .first()
  await expect(pointerRow).toBeVisible({ timeout: 15_000 })
  await expect(pointerRow).not.toHaveAttribute("data-message-id", /^temp_/)

  const match = page.url().match(/\/w\/([^/]+)\/s\/([^/?]+)/)
  expect(match).toBeTruthy()
  const [, workspaceId, channelStreamId] = match!
  return { workspaceId, channelStreamId, threadMessageId }
}

test.describe("Message share-to-parent", () => {
  let testId: string

  test.beforeEach(async ({ page }) => {
    const result = await loginAndCreateWorkspace(page, "share-to-parent")
    testId = result.testId
  })

  test("shares a thread message up to its parent channel", async ({ page }) => {
    const channelName = `share-${testId}`
    const threadText = `thread-reply-${testId}`
    await setUpSharedPointer(page, { channelName, threadText })
  })
})
