import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace, switchToAllView } from "./helpers"

test.describe("Editor Auto-Focus", () => {
  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "focus-test")
  })

  test("main editor refocuses after stream navigation", async ({ page }) => {
    const testId = Date.now().toString(36)

    const channelName = `focus-nav-${testId}`
    await createChannel(page, channelName, { switchToAll: false })

    await switchToAllView(page)

    await page.getByRole("link", { name: "Drafts" }).click()
    await expect(page.getByRole("heading", { name: "Drafts" })).toBeVisible({ timeout: 15_000 })

    const sidebarLink = page.getByRole("link", { name: `#${channelName}` })
    await expect(sidebarLink).toBeVisible({ timeout: 15_000 })
    await sidebarLink.click()
    await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 15_000 })

    const mainEditor = page.locator("[data-editor-zone='main'] [contenteditable='true']")
    await expect(mainEditor).toBeFocused({ timeout: 10000 })
  })

  test("type-to-focus: typing focuses main editor and inserts character", async ({ page }) => {
    const testId = Date.now().toString(36)
    const channelName = `focus-type-${testId}`
    await createChannel(page, channelName, { switchToAll: false })

    await page.locator("header").first().click()

    const mainEditor = page.locator("[data-editor-zone='main'] [contenteditable='true']")
    await expect(mainEditor).not.toBeFocused()

    await page.keyboard.press("h")

    await expect(mainEditor).toBeFocused({ timeout: 15_000 })
    await expect(mainEditor).toContainText("h")
  })
})
