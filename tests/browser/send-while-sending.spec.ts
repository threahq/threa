import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, createScratchpadFromSidebar, generateTestId } from "./helpers"

/**
 * The composer clears the moment a send starts, but the send stays in flight
 * while it persists. Messages typed and sent at a typist's pace inside that
 * window must each arrive as their own message, in the order typed.
 */
test.describe.configure({ timeout: 90_000 })

async function sendAtTypingPace(page: Page, messages: string[]) {
  const editor = page.getByRole("textbox", { name: "Message input" })
  await editor.click()
  for (const message of messages) {
    await editor.pressSequentially(message, { delay: 60 })
    await page.keyboard.press("Enter")
  }
  return editor
}

async function ownRows(page: Page, messages: string[]): Promise<string[]> {
  const texts = await page.getByRole("main").locator(".message-item").allInnerTexts()
  return texts.filter((text) => messages.some((message) => text.includes(message)))
}

test("messages sent at a typist's pace each arrive, in order", async ({ page }) => {
  await loginAndCreateWorkspace(page)
  await createChannel(page, `rapid-${generateTestId()}`, { switchToAll: false })

  const messages = ["ok", "lol", "how are you"]
  const editor = await sendAtTypingPace(page, messages)

  const rows = page.getByRole("main").locator(".message-item")
  await expect(rows.filter({ hasText: "how are you" })).toHaveCount(1, { timeout: 10_000 })
  await expect(rows).toHaveCount(3)
  await expect(editor).toHaveText("")
  expect(await rows.allInnerTexts()).toEqual([
    expect.stringContaining("ok"),
    expect.stringContaining("lol"),
    expect.stringContaining("how are you"),
  ])
})

test("a message sent while a new scratchpad is still being created lands in it", async ({ page }) => {
  await loginAndCreateWorkspace(page)
  // The All view's New Scratchpad entry renders once the workspace has a channel.
  await createChannel(page, `rapid-${generateTestId()}`, { switchToAll: false })
  await createScratchpadFromSidebar(page)
  await expect(page).toHaveURL(/\/s\/draft_/, { timeout: 10_000 })

  const messages = ["first in the new scratchpad", "second right behind it"]
  // The first message creates the stream; every later one is posted to it.
  const postedTo: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/messages")) {
      if (request.postData()?.includes(messages[1])) postedTo.push(request.postDataJSON().streamId)
    }
  })
  const editor = await sendAtTypingPace(page, messages)

  await expect(page).toHaveURL(/\/s\/stream_/, { timeout: 20_000 })
  const rows = page.getByRole("main").locator(".message-item")
  await expect(rows.filter({ hasText: messages[1] })).toHaveCount(1, { timeout: 20_000 })
  await expect(editor).toHaveText("")
  expect(await ownRows(page, messages)).toEqual(messages.map((message) => expect.stringContaining(message)))

  const createdStreamId = new URL(page.url()).pathname.split("/").pop()
  await expect.poll(() => postedTo, { timeout: 20_000 }).toEqual([createdStreamId])
})
