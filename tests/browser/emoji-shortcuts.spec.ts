import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, openComposerFixture } from "./helpers"
import { DESKTOP_GRID_COLUMNS } from "../../apps/frontend/src/lib/emoji-picker"

const EMOJI_RE = /\p{Extended_Pictographic}/u

async function gridEmoji(cell: import("@playwright/test").Locator): Promise<string> {
  return (await cell.getByRole("img").getAttribute("aria-label")) ?? ""
}

test.describe("Emoji Shortcuts", () => {
  async function setupWorkspaceWithEditor(page: import("@playwright/test").Page) {
    await loginAndCreateWorkspace(page, "emoji")

    await page.getByRole("button", { name: "+ New Scratchpad" }).click()
    await expect(page.locator("[data-slot='empty']")).toBeVisible({ timeout: 15_000 })

    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    return editor
  }

  async function setupComposerEditor(page: import("@playwright/test").Page) {
    await openComposerFixture(page)
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    return editor
  }

  test("should show emoji picker when typing colon", async ({ page }) => {
    await setupComposerEditor(page)

    await page.keyboard.type(":")

    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 15_000 })
  })

  test("should insert emoji when pressing Enter on selected item", async ({ page }) => {
    const editor = await setupComposerEditor(page)

    await page.keyboard.type(":smile")

    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 15_000 })

    await page.keyboard.press("Enter")

    await expect(editor).toContainText(EMOJI_RE)

    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()
  })

  test("should auto-convert :shortcode: when typing closing colon", async ({ page }) => {
    const editor = await setupComposerEditor(page)

    await page.keyboard.type(":fire:")

    await expect(editor).toContainText(EMOJI_RE, { timeout: 15_000 })

    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()
  })

  test("Down then Right then Enter inserts the highlighted emoji, not the first", async ({ page }) => {
    const editor = await setupComposerEditor(page)

    await page.keyboard.type(":")
    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 15_000 })
    const buttons = page.locator("[data-emoji-grid] [role='option']")
    const first = await gridEmoji(buttons.first())

    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowRight")
    const target = buttons.nth(DESKTOP_GRID_COLUMNS + 1)
    await expect(target).toHaveAttribute("data-selected", "true")
    const picked = await gridEmoji(target)
    expect(picked).not.toBe(first)

    await page.keyboard.press("Enter")
    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()
    await expect(editor).toHaveText(picked)
  })

  test("should send a message ending in an emoticon as its emoji (e.g. :) smiley)", async ({ page }) => {
    await setupWorkspaceWithEditor(page)

    await page.keyboard.type("hello :)")
    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()

    await page.keyboard.press("Enter")

    await expect(
      page.getByRole("main").getByRole("paragraph").filter({ hasText: "hello" }).getByRole("img", { name: "🙂" })
    ).toBeVisible({ timeout: 15_000 })
  })

  test("should send message with Enter after dismissing emoji picker with Escape", async ({ page }) => {
    await setupWorkspaceWithEditor(page)

    await page.keyboard.type("hello :")

    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 15_000 })

    await page.keyboard.press("Escape")
    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()

    await page.keyboard.type(") done")

    await page.keyboard.press("Enter")

    await expect(page.getByRole("main").getByText("hello :) done")).toBeVisible({ timeout: 15_000 })
  })
})
