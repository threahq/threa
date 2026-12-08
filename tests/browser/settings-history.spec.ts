import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspaceViaApi } from "./helpers"

/** The settings window, opened from the sidebar so it sits on the app's own history. */
async function openSettings(page: Page, workspaceId: string) {
  await page.goto(`/w/${workspaceId}`)
  await page.locator("[data-settings-entry]").first().click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("navigation", { name: "Settings pages" })).toBeVisible()
  return dialog
}

function openPage(page: Page, name: string) {
  return page
    .getByRole("dialog")
    .getByRole("navigation", { name: "Settings pages" })
    .getByRole("link", { name, exact: true })
    .click()
}

const pageHeading = (page: Page, name: string) => page.getByRole("dialog").getByRole("heading", { level: 2, name })

test.describe("Settings history", () => {
  test("every page is an entry Back and Forward walk, and close unwinds them", async ({ page }) => {
    const { workspaceId } = await loginAndCreateWorkspaceViaApi(page, "settings-history")
    await openSettings(page, workspaceId)

    await openPage(page, "Appearance")
    await expect(pageHeading(page, "Appearance")).toBeVisible()
    await openPage(page, "Keyboard & composer")
    await expect(pageHeading(page, "Keyboard & composer")).toBeVisible()

    await page.goBack()
    await expect(pageHeading(page, "Appearance")).toBeVisible()
    await page.goForward()
    await expect(pageHeading(page, "Keyboard & composer")).toBeVisible()

    await page.getByRole("button", { name: "Close settings" }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page).not.toHaveURL(/settings=/)
    // The window's entries are behind Forward now, as after pressing Back through them.
    await page.goForward()
    await expect(page).toHaveURL(/settings=/)
  })
})
