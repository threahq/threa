import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, pressEditorShortcut } from "./helpers"

test.describe("Formatting Shortcuts", () => {
  test.describe("shortcuts work after sending message", () => {
    test.beforeEach(async ({ page }) => {
      await loginAndCreateWorkspace(page, "formatting")
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })
    })

    test("should work on fresh editor after send", async ({ page }) => {
      const editor = page.locator("[data-editor-zone='main'] [contenteditable='true']")
      await editor.click()

      await page.keyboard.type("First message")
      await page.keyboard.press("Meta+Enter")

      await expect(page.locator("p").filter({ hasText: "First message" }).first()).toBeVisible({ timeout: 15_000 })

      await expect
        .poll(async () => ((await editor.textContent()) ?? "").trim(), {
          timeout: 10000,
          message: "editor should be cleared after sending a message",
        })
        .toBe("")

      await editor.click()
      await pressEditorShortcut(editor, "b")
      await page.keyboard.type("bold text")

      await expect(editor.locator("strong")).toContainText("bold text")
    })
  })
})
