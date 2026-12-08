import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, generateTestId } from "./helpers"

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
