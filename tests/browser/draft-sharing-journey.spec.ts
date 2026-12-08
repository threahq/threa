import { test, expect, type Page } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

/**
 * User-journey e2e for board⇄timeline draft sharing (the 2026-08-06 staging
 * rework). Each test is a naive user's flow, asserted at the surface — no
 * implementation reach-ins beyond what a user can see.
 *
 * 1. A half-typed timeline reply is pick-up-able from the conversation's card
 *    on the board, and continuing there works.
 * 2. Stashing on the board STICKS: the resting button stops advertising, the
 *    reopened composer is empty, and the pile still offers the row.
 * 3. Sending a fast-typed message never leaves a stray draft behind.
 */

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
    await page.keyboard.press("Enter")
    await page.waitForTimeout(700)
  })

  test("a half-typed timeline reply is picked up from the board and continues there", async ({ page }) => {
    const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
    await typeInto(page, composer, "I think we should wait until the")
    await page.waitForTimeout(900) // debounce persists it

    await page.goto(`/w/${workspaceId}/board?lens=all`)
    await page
      .getByRole("button", { name: /write a reply/i })
      .first()
      .click()
    const boardComposer = page.locator("[contenteditable='true']").last()
    await expect(boardComposer).toBeFocused({ timeout: 10_000 })

    // The pile offers the timeline draft as "From elsewhere"; picking it lands
    // the content here with no error toast (take-over, never a refusal).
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

    // Continuing the thought works in place.
    const continued = page.locator("[contenteditable='true']").last()
    await continued.click()
    await page.keyboard.press("End")
    await continued.pressSequentially(" metrics settle.", { delay: 3 })
    await expect(continued).toContainText("I think we should wait until the metrics settle.")
  })
})
