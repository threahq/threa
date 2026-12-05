import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, generateTestId } from "./helpers"

/**
 * The composer clears the moment a send starts, but the send stays in flight
 * while it persists locally. A quick follow-up typed and sent in that window
 * must go out once the first send finishes, not stay stuck in the composer.
 */
test("a message sent while the previous send is in flight still sends", async ({ page }) => {
  await loginAndCreateWorkspace(page)
  await createChannel(page, `rapid-${generateTestId()}`, { switchToAll: false })

  const editor = page.getByRole("textbox", { name: "Message input" })
  await editor.click()
  await editor.pressSequentially("ok")
  await page.keyboard.press("Enter")
  // A fast typist's pace, inside the first send's persistence window.
  await editor.pressSequentially("lol", { delay: 60 })
  await page.keyboard.press("Enter")

  const rows = page.getByRole("main").locator(".message-item")
  await expect(rows.filter({ hasText: "lol" })).toHaveCount(1, { timeout: 10_000 })
  // The row shows as its send starts, so this lands while "lol" is still in flight.
  await editor.pressSequentially(":tada:")
  await page.keyboard.press("Enter")
  await expect(rows.filter({ hasText: "🎉" })).toHaveCount(1, { timeout: 10_000 })
  await expect(editor).toHaveText("")
  expect(await rows.allInnerTexts()).toEqual([
    expect.stringContaining("ok"),
    expect.stringContaining("lol"),
    expect.stringContaining("🎉"),
  ])
})
