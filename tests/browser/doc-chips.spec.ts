import { test, expect } from "@playwright/test"
import {
  createChannelViaApi,
  createDocViaApi,
  loginAndCreateWorkspace,
  workspaceIdFromUrl,
  pane,
  docEditor,
  docChip,
  openChannel,
  renameDoc,
} from "./helpers"

/**
 * A doc chip points at a doc from a message or from another doc. Picking one with `/docs` in a channel composer
 * sends a chip that opens the doc pane; pasting a doc URL into a doc links the two, and the target lists the
 * source under "Linked from", opening it on the block that holds the link. `/doc <title>` creates a titled doc in
 * the stream composed in and links it in place.
 */

test.describe.configure({ timeout: 120_000 })

test.describe("Doc chips", () => {
  test("should send a doc chip that opens the doc pane when a doc is picked with /docs in a channel", async ({
    page,
  }) => {
    const { testId } = await loginAndCreateWorkspace(page, "doc-chip")
    const workspaceId = workspaceIdFromUrl(page)
    const channelId = await createChannelViaApi(page, workspaceId, `chips-${testId}`, "private")
    const docId = await createDocViaApi(page, workspaceId, channelId)
    const title = `Runbook ${testId}`
    await renameDoc(page, workspaceId, docId, title)

    await openChannel(page, workspaceId, channelId)
    const composer = pane(page, channelId).locator("[contenteditable='true']").last()
    await composer.click()
    await page.keyboard.type(`/docs Runbook ${testId.slice(0, 4)}`)
    const option = page.getByRole("listbox", { name: "Doc suggestions" }).getByRole("option").filter({ hasText: title })
    await expect(option).toBeVisible({ timeout: 10000 })
    await page.keyboard.press("Enter")
    await expect(docChip(composer)).toContainText(title)
    await page.keyboard.press("Enter")

    const sentChip = docChip(page.locator(`[data-stream-scroller="${channelId}"]`)).filter({ hasText: title })
    await expect(sentChip).toBeVisible({ timeout: 15000 })
    await sentChip.click()
    await expect(pane(page, docId)).toBeVisible({ timeout: 15000 })
    await expect(docEditor(page, docId)).toBeAttached({ timeout: 15000 })
  })
})
