import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace, switchToAllView } from "./helpers"

/**
 * Tests for editor auto-focus behavior:
 *
 * 1. Main editor focused on page load
 * 2. Main editor refocused after stream navigation
 * 3. Thread panel editor focused on panel open
 * 4. Type-to-focus: typing in main view focuses main editor + inserts character
 * 5. Type-to-focus: typing with panel open focuses panel editor when last clicked
 * 6. Focus restoration after inline edit cancel
 */

test.describe("Editor Auto-Focus", () => {
  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "focus-test")
  })

  test("main editor refocuses after stream navigation", async ({ page }) => {
    const testId = Date.now().toString(36)

    // Create a channel then navigate away and back
    const channelName = `focus-nav-${testId}`
    await createChannel(page, channelName, { switchToAll: false })

    // Switch to the type-based "All" sidebar layout so the channel link is
    // always visible (the old Smart/All toggle button is gone — layout is now
    // driven by the persisted sidebar config).
    await switchToAllView(page)

    // Navigate to Drafts (away from channel)
    await page.getByRole("link", { name: "Drafts" }).click()
    await expect(page.getByRole("heading", { name: "Drafts" })).toBeVisible({ timeout: 5000 })

    // Navigate back to the channel via sidebar link (text includes # prefix)
    const sidebarLink = page.getByRole("link", { name: `#${channelName}` })
    await expect(sidebarLink).toBeVisible({ timeout: 5000 })
    await sidebarLink.click()
    await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 5000 })

    // Editor should be focused after navigation
    const mainEditor = page.locator("[data-editor-zone='main'] [contenteditable='true']")
    await expect(mainEditor).toBeFocused({ timeout: 10000 })
  })

  test("type-to-focus: typing focuses main editor and inserts character", async ({ page }) => {
    const testId = Date.now().toString(36)
    const channelName = `focus-type-${testId}`
    await createChannel(page, channelName, { switchToAll: false })

    // Click somewhere outside the editor to blur it (e.g. the header)
    await page.locator("header").first().click()

    // Verify the editor lost focus
    const mainEditor = page.locator("[data-editor-zone='main'] [contenteditable='true']")
    await expect(mainEditor).not.toBeFocused()

    // Type a character — should auto-focus and insert
    await page.keyboard.press("h")

    await expect(mainEditor).toBeFocused({ timeout: 2000 })
    await expect(mainEditor).toContainText("h")
  })
})
