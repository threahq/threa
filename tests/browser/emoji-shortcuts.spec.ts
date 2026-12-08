import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, openComposerFixture } from "./helpers"
import { DESKTOP_GRID_COLUMNS } from "../../apps/frontend/src/lib/emoji-picker"

// Emoji is inserted as plain text (the unicode character), not a `[data-type='emoji']`
// atom node — the composer switched to editable text so mobile browsers can delete it
// natively. Assert the inserted grapheme rather than the legacy node.
const EMOJI_RE = /\p{Extended_Pictographic}/u

/** The emoji a picker cell offers: the cell draws it from the sheet, named by its character. */
async function gridEmoji(cell: import("@playwright/test").Locator): Promise<string> {
  return (await cell.getByRole("img").getAttribute("aria-label")) ?? ""
}

/**
 * Emoji shortcut E2E tests.
 *
 * Tests the Slack-style :shortcode: emoji feature:
 * 1. Emoji picker popup appears when typing ":"
 * 2. Query filters emoji results
 * 3. Selecting emoji inserts it
 * 4. Typing :shortcode: auto-converts to emoji
 */

test.describe("Emoji Shortcuts", () => {
  // Helper to set up a workspace with an editor ready
  async function setupWorkspaceWithEditor(page: import("@playwright/test").Page) {
    await loginAndCreateWorkspace(page, "emoji")

    // Create a scratchpad to get an editor
    await page.getByRole("button", { name: "+ New Scratchpad" }).click()
    await expect(page.getByText(/Type a message|No messages yet/)).toBeVisible({ timeout: 5000 })

    // Get the editor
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
    const editor = await setupComposerEditor(page)

    // Type ":" to trigger emoji picker
    await page.keyboard.type(":")

    // Emoji grid should appear
    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 2000 })
  })

  test("should insert emoji when pressing Enter on selected item", async ({ page }) => {
    const editor = await setupComposerEditor(page)

    // Type ":smile" to search
    await page.keyboard.type(":smile")

    // Wait for grid
    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 2000 })

    // Press Enter to select first item
    await page.keyboard.press("Enter")

    // Emoji should be inserted
    await expect(editor).toContainText(EMOJI_RE)

    // Grid should close
    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()
  })

  test("should auto-convert :shortcode: when typing closing colon", async ({ page }) => {
    const editor = await setupComposerEditor(page)

    // Type a complete shortcode with closing colon
    await page.keyboard.type(":fire:")

    // Emoji should be auto-converted to the emoji character
    await expect(editor).toContainText(EMOJI_RE, { timeout: 2000 })

    // The emoji picker should NOT be visible (input rule handled it)
    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()
  })

  test("Down then Right then Enter inserts the highlighted emoji, not the first", async ({ page }) => {
    const editor = await setupComposerEditor(page)

    await page.keyboard.type(":")
    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 2000 })
    const buttons = page.locator("[data-emoji-grid] button")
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
    const editor = await setupWorkspaceWithEditor(page)

    // The colon triggers the emoji picker, but ")" has no matches
    await page.keyboard.type("hello :)")
    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()

    // Press Enter — should send the message, not insert a newline
    await page.keyboard.press("Enter")

    // Message should appear in the stream (scoped to main to avoid matching sidebar preview)
    await expect(
      page.getByRole("main").getByRole("paragraph").filter({ hasText: "hello" }).getByRole("img", { name: "🙂" })
    ).toBeVisible({ timeout: 5000 })
  })

  test("should send message with Enter after dismissing emoji picker with Escape", async ({ page }) => {
    const editor = await setupWorkspaceWithEditor(page)

    // Type ":" to trigger picker
    await page.keyboard.type("hello :")

    // Wait for grid
    await expect(page.locator("[data-emoji-grid]")).toBeVisible({ timeout: 2000 })

    // Dismiss with Escape
    await page.keyboard.press("Escape")
    await expect(page.locator("[data-emoji-grid]")).not.toBeVisible()

    // Type more text
    await page.keyboard.type(") done")

    // Press Enter — should send
    await page.keyboard.press("Enter")

    // Message should appear (scoped to main to avoid matching sidebar preview)
    await expect(page.getByRole("main").getByText("hello :) done")).toBeVisible({ timeout: 5000 })
  })
})
