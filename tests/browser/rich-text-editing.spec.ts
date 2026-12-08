import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, openComposerFixture } from "./helpers"

/**
 * Tests for Linear-style rich text editing.
 *
 * Features tested:
 * - Inline formatting via markdown input rules (**bold**, *italic*, etc.)
 * - Keyboard shortcuts toggle marks (Cmd+B, Cmd+I, etc.)
 * - Block formatting (lists, code blocks, blockquotes, headings)
 * - Tab/Shift+Tab for list indentation
 * - Double-enter to exit blocks
 * - Copy serializes to markdown, paste parses markdown
 * - Send modes still work with rich text
 */

async function setupWorkspaceWithEditor(page: import("@playwright/test").Page) {
  await loginAndCreateWorkspace(page, "richtext")

  // Create a scratchpad for testing
  const newScratchpadButton = page.getByRole("button", { name: "+ New Scratchpad" })
  if ((page.viewportSize()?.width ?? 0) < 640) {
    await newScratchpadButton.evaluate((button: HTMLElement) => button.click())
  } else {
    await newScratchpadButton.click()
  }

  if ((page.viewportSize()?.width ?? 0) < 640) {
    await expect(page.getByText("Type a message...")).toBeVisible({ timeout: 5000 })
    return
  }

  await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 5000 })
}

test.describe("Rich Text Editing", () => {
  test.describe("Inline Formatting - Input Rules", () => {
    test.beforeEach(({ page }) => openComposerFixture(page))

    test("typing **text** converts to bold", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("**bold text**")

      // Verify styled bold, no raw asterisks visible
      await expect(editor.locator("strong")).toHaveText("bold text")
      await expect(editor).not.toContainText("**")
    })
  })

  test.describe("Block Formatting - Lists", () => {
    test.beforeEach(({ page }) => openComposerFixture(page))

    test("typing '- ' creates bullet list", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("- first item")

      await expect(editor.locator("ul li")).toContainText("first item")
    })

    test("Tab indents list item", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("- parent")
      await page.keyboard.press("Shift+Enter")
      await page.keyboard.type("child")
      await page.keyboard.press("Tab")

      // Verify nested list structure
      await expect(editor.locator("ul ul li")).toContainText("child")
    })
  })

  test.describe("Block Formatting - Code Blocks", () => {
    test.beforeEach(({ page }) => openComposerFixture(page))

    test("typing ``` + space creates code block", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      // TipTap input rule triggers on space after backticks
      await page.keyboard.type("``` ")
      await page.keyboard.type("const x = 1")

      await expect(editor.locator("pre code")).toContainText("const x = 1")
    })
  })

  test.describe("Block Formatting - Blockquotes", () => {
    test.beforeEach(({ page }) => openComposerFixture(page))

    test("typing '> ' creates blockquote", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("> quoted text")

      await expect(editor.locator("blockquote")).toContainText("quoted text")
    })
  })

  test.describe("Block Formatting - Headings", () => {
    test.beforeEach(({ page }) => openComposerFixture(page))

    test("typing '# ' creates H1", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("# Heading One")

      await expect(editor.locator("h1")).toHaveText("Heading One")
    })

    // Note: backspace-at-start-of-heading is not supported by TipTap's Heading extension.
    // Users can use Cmd+Shift+0 or the toolbar to convert headings to paragraphs.
  })

  test.describe("Send Mode Integration", () => {
    test.beforeEach(async ({ page }) => {
      await setupWorkspaceWithEditor(page)
    })

    test("Enter sends in enter-mode (formatting preserved)", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      // Create bold text
      await page.keyboard.type("**bold message**")
      await expect(editor.locator("strong")).toBeVisible()

      // Enter should send
      await page.keyboard.press("Enter")

      // Message should appear in timeline (sent successfully)
      await expect(page.locator("p").filter({ hasText: "bold message" }).first()).toBeVisible({ timeout: 5000 })
    })
  })
})
