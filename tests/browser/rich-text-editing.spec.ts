import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, openComposerFixture } from "./helpers"

async function setupWorkspaceWithEditor(page: import("@playwright/test").Page) {
  await loginAndCreateWorkspace(page, "richtext")

  const newScratchpadButton = page.getByRole("button", { name: "+ New Scratchpad" })
  if ((page.viewportSize()?.width ?? 0) < 640) {
    await newScratchpadButton.evaluate((button: HTMLElement) => button.click())
  } else {
    await newScratchpadButton.click()
  }

  if ((page.viewportSize()?.width ?? 0) < 640) {
    await expect(page.getByText("Type a message...")).toBeVisible({ timeout: 15_000 })
    return
  }

  await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })
}

test.describe("Rich Text Editing", () => {
  test.describe("Inline Formatting - Input Rules", () => {
    test.beforeEach(({ page }) => openComposerFixture(page))

    test("typing **text** converts to bold", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("**bold text**")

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

      await expect(editor.locator("ul ul li")).toContainText("child")
    })
  })

  test.describe("Block Formatting - Code Blocks", () => {
    test.beforeEach(({ page }) => openComposerFixture(page))

    test("typing ``` + space creates code block", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("``` ")
      await page.keyboard.type("const x = 1")

      await expect(editor.locator("pre code")).toContainText("const x = 1")
    })

    test("should keep the caret in place when a language is picked", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("``` ")
      await page.keyboard.type("const x = 1")
      await page.keyboard.press("ArrowLeft")
      await page.keyboard.press("ArrowLeft")

      await editor.getByRole("button", { name: /^Code language/ }).click()
      await page.getByRole("option", { name: "Python" }).click()
      await expect(editor.getByRole("button", { name: "Code language: Python" })).toBeVisible()
      await page.keyboard.type("Y")

      await expect(editor.locator("pre code")).toHaveText("const x =Y 1")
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

    test("Backspace at the start of a heading turns it into a paragraph", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("Intro")
      await page.keyboard.press("Shift+Enter")
      await page.keyboard.type("# Heading One")
      await expect(editor.locator("h1")).toHaveText("Heading One")

      await page.keyboard.press("Home")
      await page.evaluate(() => new Promise(requestAnimationFrame))
      await page.keyboard.press("Backspace")

      await expect(editor.locator("h1")).toHaveCount(0)
      await expect(editor.locator("p").filter({ hasText: "Heading One" })).toBeVisible()
    })
  })

  test.describe("Send Mode Integration", () => {
    test.beforeEach(async ({ page }) => {
      await setupWorkspaceWithEditor(page)
    })

    test("Enter sends in enter-mode (formatting preserved)", async ({ page }) => {
      const editor = page.locator("[contenteditable='true']")
      await editor.click()
      await page.keyboard.type("**bold message**")
      await expect(editor.locator("strong")).toBeVisible()

      await page.keyboard.press("Enter")

      await expect(page.locator("p").filter({ hasText: "bold message" }).first()).toBeVisible({ timeout: 15_000 })
    })
  })
})
