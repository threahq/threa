import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

test("stashed drafts are deleted from the keyboard without losing focus", async ({ page }) => {
  await loginAndCreateWorkspace(page, "draft-keys")
  await createChannel(page, `draft-keys-${Date.now().toString(36)}`, { switchToAll: false })

  const editor = page.locator("[data-editor-zone='main'] [contenteditable='true']")
  await expect(editor).toBeFocused({ timeout: 15_000 })

  const trigger = page.getByRole("button", { name: /^Drafts/ })
  const bodies = ["oldest stashed body", "middle stashed body", "newest stashed body"]
  for (const [index, body] of bodies.entries()) {
    await page.keyboard.type(body)
    await page.keyboard.press("ControlOrMeta+s")
    await expect(editor).toHaveText("")
    await expect(trigger).toHaveAccessibleName(`Drafts (${index + 1} saved)`)
  }

  const row = (body: string) => page.locator("[data-draft-row]").filter({ hasText: body })
  const confirm = page.getByRole("alertdialog").getByRole("button", { name: "Delete" })

  await page.keyboard.press("ControlOrMeta+s")
  await expect(row("newest stashed body")).toBeFocused()

  await page.keyboard.press("ArrowDown")
  await expect(row("middle stashed body")).toBeFocused()

  await page.keyboard.press("Delete")
  await expect(confirm).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(row("middle stashed body")).toBeFocused()
  await expect(page.locator("[data-draft-row]")).toHaveCount(3)

  await page.keyboard.press("Delete")
  await expect(confirm).toBeFocused()
  await page.keyboard.down("Enter")
  await expect(row("middle stashed body")).toHaveCount(0)
  await expect(row("oldest stashed body")).toBeFocused()
  await page.keyboard.down("Enter")
  await page.keyboard.up("Enter")
  await expect(row("oldest stashed body")).toBeFocused()
  await expect(editor).toHaveText("")

  await page.keyboard.press("Delete")
  await expect(confirm).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(row("oldest stashed body")).toHaveCount(0)
  await expect(row("newest stashed body")).toBeFocused()

  await page.keyboard.press("Delete")
  await expect(confirm).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.locator("[data-draft-row]")).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expect(trigger).toHaveAccessibleName("Drafts")

  await page.keyboard.type("still typing")
  await expect(editor).toHaveText("still typing")
})
