import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

const TEST_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49,
  0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0xd4,
  0xef, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

const PRESIGN_URL_PATTERN = /\/attachments\/[^/]+\/url(\?|$)/

test.describe("Stable attachment content URLs", () => {
  test("timeline image renders from the deterministic content URL with no presign round trip", async ({ page }) => {
    const presignRequests: string[] = []
    page.on("request", (request) => {
      if (PRESIGN_URL_PATTERN.test(request.url())) presignRequests.push(request.url())
    })

    const testId = Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    await loginAndCreateWorkspace(page, "media-cache")
    await createChannel(page, `media-${testId}`)

    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    await page.evaluate(async (imageData) => {
      const editorEl = document.querySelector("[contenteditable='true']")
      if (!editorEl) throw new Error("Editor not found")
      const blob = new Blob([new Uint8Array(imageData)], { type: "image/png" })
      const file = new File([blob], "photo.png", { type: "image/png" })
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(file)
      editorEl.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dataTransfer })
      )
    }, Array.from(TEST_PNG))
    await expect(editor.locator("span[data-type='attachment-reference']")).toBeVisible({ timeout: 10000 })

    await page.getByRole("button", { name: "Send", exact: true }).first().click()
    await expect(editor.locator("span[data-type='attachment-reference']")).toHaveCount(0, { timeout: 15000 })

    const timelineImg = page.locator("img[src*='/content?variant=thumbnail']").first()
    await expect(timelineImg).toBeAttached({ timeout: 15000 })
    const src = await timelineImg.getAttribute("src")
    expect(src).toContain("/api/workspaces/")
    expect(src).toMatch(/\/attachments\/[^/]+\/content\?variant=thumbnail$/)

    const rawResponse = await page.request.get(src!.replace("?variant=thumbnail", ""))
    expect(rawResponse.status()).toBe(200)
    expect(rawResponse.headers()["cache-control"]).toBe("private, max-age=31536000, immutable")
    expect(rawResponse.headers()["content-type"]).toBe("image/png")

    await page.reload()
    await expect(page.locator("img[src*='/content?variant=thumbnail']").first()).toBeAttached({ timeout: 15000 })
    expect(presignRequests).toEqual([])
  })
})
