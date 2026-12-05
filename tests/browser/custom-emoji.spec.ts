import { test, expect, type Page } from "@playwright/test"
import { expectApiOk, loginAndCreateWorkspaceViaApi } from "./helpers"
import { makePng } from "./synthetic-png"

/**
 * Custom emoji end to end: a member adds one in settings, sends and reacts
 * with it, then deletes it: the message falls back to the :name: text and the
 * reaction to a placeholder named by it.
 */

const NAME = "party_parrot"
const TOKEN = `:${NAME}:`

function timelineMessage(page: Page, text: string) {
  return page.getByRole("main").locator(".message-item").filter({ hasText: text }).first()
}

async function openEmojiSettings(page: Page, workspaceId: string, streamId: string) {
  await page.goto(`/w/${workspaceId}/s/${streamId}?settings=workspace-emoji`)
  return page.getByRole("region", { name: "Custom emoji" })
}

test.describe("Custom emoji", () => {
  test("a member adds, uses, reacts with and deletes a custom emoji", async ({ page }) => {
    test.setTimeout(90_000)
    const { workspaceId } = await loginAndCreateWorkspaceViaApi(page, "custom-emoji")
    const anchorText = `Custom emoji anchor ${Date.now().toString(36)}`

    const streamRes = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
      data: { type: "channel", slug: `emoji-${Date.now().toString(36)}`, visibility: "public" },
    })
    await expectApiOk(streamRes, "Create channel")
    const { stream } = (await streamRes.json()) as { stream: { id: string } }
    await expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId: stream.id, content: anchorText },
      }),
      "Create anchor message"
    )

    // 1. Add it in settings.
    const section = await openEmojiSettings(page, workspaceId, stream.id)
    await section.getByRole("button", { name: "New emoji" }).click()
    const dialog = page.getByRole("dialog", { name: "New emoji" })
    await dialog.locator('input[type="file"]').setInputFiles({
      name: `${NAME}.png`,
      mimeType: "image/png",
      buffer: makePng(),
    })
    await expect(dialog.getByRole("textbox", { name: `Name for ${NAME}.png` })).toHaveValue(NAME)
    await dialog.getByRole("button", { name: "Add" }).click()
    await expect(dialog).toBeHidden({ timeout: 15_000 })
    const row = section.locator("li").filter({ hasText: TOKEN })
    await expect(row).toBeVisible()
    await expect(row.locator(`img[alt="${TOKEN}"]`)).toBeVisible()
    await page.getByRole("button", { name: "Close settings" }).click()
    await expect(page).not.toHaveURL(/settings=/)

    // 2. Send it from the composer.
    const anchor = timelineMessage(page, anchorText)
    await expect(anchor).toBeVisible({ timeout: 10_000 })
    const editor = page.getByRole("main").locator("[contenteditable='true']").first()
    await editor.click()
    await page.keyboard.type(`Look ${TOKEN}`)
    await expect(editor.locator(`img[alt="${TOKEN}"]`)).toBeVisible()
    await page.keyboard.press("Enter")
    const sent = timelineMessage(page, "Look")
    await expect(sent.locator(`img[alt="${TOKEN}"]`)).toBeVisible({ timeout: 10_000 })

    // 3. React with it through the picker.
    await anchor.hover()
    await anchor.getByRole("button", { name: "Add reaction" }).first().click()
    await page.getByPlaceholder("Search emoji...").last().fill(NAME)
    await page.getByRole("option", { name: TOKEN }).first().click()
    const pill = anchor.locator("button").filter({ has: page.locator(`img[alt="${TOKEN}"]`) })
    await expect(pill).toBeVisible({ timeout: 5_000 })
    await expect(pill).toContainText("1")

    // 4. Delete it; the message falls back to text, the reaction to a placeholder named by it.
    const reopened = await openEmojiSettings(page, workspaceId, stream.id)
    await reopened.getByRole("button", { name: `Remove ${TOKEN}` }).click()
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click()
    await expect(reopened.locator("li").filter({ hasText: TOKEN })).toHaveCount(0)
    await page.getByRole("button", { name: "Close settings" }).click()

    await expect(sent).toContainText(TOKEN)
    await expect(sent.locator(`img[alt="${TOKEN}"]`)).toHaveCount(0)
    const placeholderPill = anchor.locator("button").filter({ has: page.getByRole("img", { name: TOKEN }) })
    await expect(placeholderPill).toBeVisible()
    await expect(placeholderPill).toHaveText("1")
    await expect(anchor.locator(`img[alt="${TOKEN}"]`)).toHaveCount(0)
    await placeholderPill.click()
    await expect(placeholderPill).toHaveCount(0, { timeout: 5_000 })
  })
})
