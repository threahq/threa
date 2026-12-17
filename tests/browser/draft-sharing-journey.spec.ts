import { test, expect, type Page } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

function workspaceIdFrom(page: Page): string {
  const match = page.url().match(/\/w\/(ws_[a-z0-9]+)/i)
  if (!match) throw new Error(`No workspace id in url ${page.url()}`)
  return match[1]
}

async function typeInto(page: Page, editor: ReturnType<Page["locator"]>, text: string) {
  await editor.click()
  await expect(editor).toBeFocused()
  await editor.pressSequentially(text, { delay: 3 })
  await expect(editor).toContainText(text)
}

test.describe("draft sharing across surfaces", () => {
  let workspaceId: string

  test.beforeEach(async ({ page }) => {
    test.setTimeout(240_000)
    await loginAndCreateWorkspace(page, "draft-journey")
    workspaceId = workspaceIdFrom(page)
    await createChannel(page, "product-chat", { switchToAll: false })
    const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.click()
    await composer.pressSequentially("Should we ship the new onboarding this week?", { delay: 3 })
    const sent = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && /\/messages$/.test(response.url()) && response.status() === 201
    )
    await page.keyboard.press("Enter")
    await sent
    await expect(page.getByRole("main").getByText("Should we ship the new onboarding this week?").first()).toBeVisible()
  })

  test("a half-typed timeline reply is picked up from the board and continues there", async ({ page }) => {
    const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
    await typeInto(page, composer, "I think we should wait until the")
    await page.waitForFunction((text) => {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (key?.includes("draft-stage:") && (localStorage.getItem(key) ?? "").includes(text)) return true
      }
      return false
    }, "I think we should wait until the")

    await page.goto(`/w/${workspaceId}/board?lens=all`)
    await page
      .getByRole("button", { name: /write a reply/i })
      .first()
      .click()
    const boardComposer = page.locator("[contenteditable='true']").last()
    await expect(boardComposer).toBeFocused({ timeout: 10_000 })

    await page
      .getByRole("button", { name: /drafts/i })
      .last()
      .click()
    await expect(page.getByText(/from elsewhere/i)).toBeVisible({ timeout: 10_000 })
    await page.getByText("I think we should wait until the").click()
    await expect(page.locator("[data-sonner-toast][data-type='error']")).toHaveCount(0)
    await expect(page.locator("[contenteditable='true']").last()).toContainText("I think we should wait until the", {
      timeout: 10_000,
    })

    const continued = page.locator("[contenteditable='true']").last()
    await continued.click()
    await page.keyboard.press("End")
    await continued.pressSequentially(" metrics settle.", { delay: 3 })
    await expect(continued).toContainText("I think we should wait until the metrics settle.")
  })
})
