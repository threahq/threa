import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, pressEditorShortcut } from "./helpers"

/**
 * Tests for formatting keyboard shortcuts.
 *
 * The editor displays rich text formatting visually (bold, italic, etc.)
 * but exports as markdown when copying or sending.
 *
 * Shortcuts:
 * - Cmd+B → bold (visually styled, exports as **text**)
 * - Cmd+I → italic (visually styled, exports as *text*)
 * - Cmd+Shift+S → strikethrough (visually styled, exports as ~~text~~)
 * - Cmd+Shift+C → code block
 */

test.describe("Formatting Shortcuts", () => {
  test.describe("shortcuts work after sending message", () => {
    test.beforeEach(async ({ page }) => {
      await loginAndCreateWorkspace(page, "formatting")
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 5000 })
    })

    test("should work on fresh editor after send", async ({ page }) => {
      const editor = page.locator("[data-editor-zone='main'] [contenteditable='true']")
      await editor.click()

      // Send a message first
      await page.keyboard.type("First message")
      await page.keyboard.press("Meta+Enter")

      // Wait for message to appear
      await expect(page.locator("p").filter({ hasText: "First message" }).first()).toBeVisible({ timeout: 5000 })

      // Wait for the composer to reset before exercising formatting again.
      await expect
        .poll(async () => ((await editor.textContent()) ?? "").trim(), {
          timeout: 10000,
          message: "editor should be cleared after sending a message",
        })
        .toBe("")

      // Now try the shortcut on the cleared editor
      await editor.click()
      await pressEditorShortcut(editor, "b")
      await page.keyboard.type("bold text")

      await expect(editor.locator("strong")).toContainText("bold text")
    })
  })
})
