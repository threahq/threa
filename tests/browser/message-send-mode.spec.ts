import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

test.describe("Message Send Mode", () => {
  let testId: string

  async function openSettings(page: import("@playwright/test").Page) {
    await page.keyboard.press("Meta+.")
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 15_000 })
  }

  async function setSendMode(page: import("@playwright/test").Page, mode: "enter" | "cmdEnter") {
    await openSettings(page)
    const dialog = page.getByRole("dialog")

    const keyboardPage = dialog.getByRole("link", { name: "Keyboard & composer", exact: true })
    await expect(keyboardPage).toBeVisible({ timeout: 15_000 })
    await keyboardPage.click()

    const choice = dialog.getByRole("radio", { name: mode === "enter" ? "Send message" : "Start a new line" })
    await expect(choice).toBeVisible({ timeout: 15_000 })
    await choice.click()
    await page.keyboard.press("Escape")
    await expect(dialog).not.toBeVisible()
  }

  test.beforeEach(async ({ page }) => {
    const result = await loginAndCreateWorkspace(page, "sendmode")
    testId = result.testId
  })

  test.describe("default enter mode", () => {
    test("should send message with Enter", async ({ page }) => {
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })

      const messageContent = `Enter test ${testId}`
      await page.locator("[contenteditable='true']").click()
      await page.keyboard.type(messageContent)

      await page.keyboard.press("Enter")

      await expect(page.locator("p").filter({ hasText: messageContent }).first()).toBeVisible({ timeout: 15_000 })
    })

    test("should send on a mobile-keyboard Enter (beforeinput insertParagraph)", async ({ page }) => {
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      const editor = page.locator("[contenteditable='true']")
      await expect(editor).toBeVisible({ timeout: 15_000 })

      const messageContent = `Beforeinput enter test ${testId}`
      await editor.click()
      await page.keyboard.type(messageContent)

      await editor.evaluate((element) => {
        element.dispatchEvent(
          new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertParagraph" })
        )
      })

      await expect(page.locator("p").filter({ hasText: messageContent }).first()).toBeVisible({ timeout: 15_000 })
      await expect(editor).not.toContainText(messageContent)
    })

    test("should create newline with Shift+Enter (not send)", async ({ page }) => {
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })

      const line1 = `Line1 ${testId}`
      const line2 = `Line2 ${testId}`

      await page.locator("[contenteditable='true']").click()
      await page.keyboard.type(line1)
      await page.keyboard.press("Shift+Enter")
      await page.keyboard.type(line2)

      const editor = page.locator("[contenteditable='true']")
      await expect(editor).toContainText(line1)
      await expect(editor).toContainText(line2)

      await expect(page.locator("[data-slot='empty']")).toBeVisible()
    })
  })

  test.describe("cmdEnter mode (via settings)", () => {
    test.beforeEach(async ({ page }) => {
      await setSendMode(page, "cmdEnter")
    })

    test("should send message with Cmd+Enter", async ({ page }) => {
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })

      const messageContent = `CmdEnter send test ${testId}-${Date.now()}`
      await page.locator("[contenteditable='true']").click()
      await page.keyboard.type(messageContent)

      await page.keyboard.press("Meta+Enter")

      await expect(page.locator("p").filter({ hasText: messageContent }).first()).toBeVisible({ timeout: 15_000 })
    })

    test("should create newline with Enter (not send)", async ({ page }) => {
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })

      const line1 = `CmdMode Line1 ${testId}`
      const line2 = `CmdMode Line2 ${testId}`

      await page.locator("[contenteditable='true']").click()
      await page.keyboard.type(line1)
      await page.keyboard.press("Enter")
      await page.keyboard.type(line2)

      const editor = page.locator("[contenteditable='true']")
      await expect(editor).toContainText(line1)
      await expect(editor).toContainText(line2)

      await expect(page.locator("[data-slot='empty']")).toBeVisible()
    })
  })

  test.describe("list behavior in enter mode", () => {
    test("should send after exiting list with Enter on empty item", async ({ page }) => {
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })

      await page.locator("[contenteditable='true']").click()

      await page.keyboard.type("- item 1")
      await page.keyboard.press("Shift+Enter")
      await page.keyboard.type("item 2")
      await page.keyboard.press("Enter")
      await page.keyboard.press("Enter")

      await expect(page.locator("li").filter({ hasText: "item 1" }).first()).toBeVisible({ timeout: 15_000 })
      await expect(page.locator("li").filter({ hasText: "item 2" }).first()).toBeVisible({ timeout: 15_000 })
    })
  })

  test.describe("stale closure regression", () => {
    test("should send after opening and closing mention suggestion", async ({ page }) => {
      await page.getByRole("button", { name: "+ New Scratchpad" }).click()
      await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })

      await page.locator("[contenteditable='true']").click()

      await page.keyboard.type("Hello ")

      await page.keyboard.type("@")
      await expect(page.locator('[role="listbox"]')).toBeVisible()

      await page.keyboard.press("Escape")
      await expect(page.locator('[role="listbox"]')).not.toBeVisible()

      await page.keyboard.press("Backspace")
      await page.keyboard.type("world")

      await page.keyboard.press("Enter")

      await expect(page.locator("p").filter({ hasText: "Hello world" }).first()).toBeVisible({ timeout: 15_000 })
    })
  })

  test.describe("preference persistence", () => {
    test("should persist send mode preference across page reload", async ({ page }) => {
      const channelName = `sendmode-persist-${testId}`
      await createChannel(page, channelName, { switchToAll: false })
      await expect(page).toHaveURL(/\/s\/stream_/)

      await setSendMode(page, "cmdEnter")

      async function waitForCmdEnterComposerReady() {
        await expect(page.getByText(/⌘Enter to send|Ctrl\+Enter to send/).first()).toBeVisible({ timeout: 10000 })
      }

      async function assertCmdEnterMode(messageContent: string) {
        const editor = page.getByRole("textbox", { name: "Message input" })
        const sendButton = page.getByRole("button", { name: "Send", exact: true })

        await waitForCmdEnterComposerReady()
        await expect(editor).toBeVisible({ timeout: 15_000 })
        await editor.click()
        await expect(editor).toBeFocused()
        await page.keyboard.insertText(messageContent)
        await expect(editor).toContainText(messageContent)
        await expect(sendButton).toBeEnabled({ timeout: 15_000 })

        await page.keyboard.press("Enter")
        await expect(editor).toContainText(messageContent)
        await expect(sendButton).toBeEnabled({ timeout: 15_000 })

        await sendButton.click()
        await expect(
          page.getByRole("main").locator(".message-item").filter({ hasText: messageContent }).first()
        ).toBeVisible({
          timeout: 10000,
        })
      }

      await assertCmdEnterMode(`CmdEnter-before-reload-${testId}-${Date.now()}`)

      await page.reload()

      await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 10000 })

      await assertCmdEnterMode(`CmdEnter-after-reload-${testId}-${Date.now()}`)
    })
  })
})
