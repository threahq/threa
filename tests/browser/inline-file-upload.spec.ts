import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

test.describe("Inline File Uploads", () => {
  function createTestImage(): Buffer {
    const pngData = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
      0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49,
      0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0xd4,
      0xef, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ])
    return pngData
  }

  test.beforeEach(async ({ page }) => {
    const testId = Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    await loginAndCreateWorkspace(page, "upload-test")

    const channelName = `upload-${testId}`
    await createChannel(page, channelName)
  })

  test("should insert the generated filename when pasting an image", async ({ page }) => {
    const editor = page.locator("[contenteditable='true']")
    await editor.click()

    const imageBuffer = createTestImage()

    await page.evaluate(async (imageData) => {
      const editor = document.querySelector("[contenteditable='true']")
      if (!editor) throw new Error("Editor not found")

      const uint8Array = new Uint8Array(imageData)
      const blob = new Blob([uint8Array], { type: "image/png" })
      const file = new File([blob], "screenshot.png", { type: "image/png" })

      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(file)

      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dataTransfer,
      })

      editor.dispatchEvent(pasteEvent)
    }, Array.from(imageBuffer))

    const reference = editor.locator("span[data-type='attachment-reference']")
    await expect(reference).toBeVisible({ timeout: 10000 })
    await expect(reference).toContainText("[pasted-image-1.png]")

    await expect(page.getByRole("button", { name: "Preview pasted-image-1.png" })).toBeVisible({ timeout: 15_000 })

    await page.getByRole("button", { name: "Preview pasted-image-1.png" }).hover()
    const host = editor.locator(".composer-pill-highlighted")
    await expect(host).toBeVisible()
    const [hostBox, chipBox] = await Promise.all([host.boundingBox(), reference.boundingBox()])
    expect(hostBox).toEqual(chipBox)
  })

  test("should open lightbox when clicking image link in sent message", async ({ page }) => {
    const editor = page.locator("[contenteditable='true']")
    await editor.click()

    const imageBuffer = createTestImage()
    await page.evaluate(async (imageData) => {
      const editor = document.querySelector("[contenteditable='true']")
      if (!editor) throw new Error("Editor not found")

      const uint8Array = new Uint8Array(imageData)
      const blob = new Blob([uint8Array], { type: "image/png" })
      const file = new File([blob], "screenshot.png", { type: "image/png" })

      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(file)

      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dataTransfer,
      })

      editor.dispatchEvent(pasteEvent)
    }, Array.from(imageBuffer))

    await expect(editor.locator("span[data-type='attachment-reference']")).toBeVisible({ timeout: 10000 })
    await expect(page.getByRole("button", { name: "Preview pasted-image-1.png" })).toBeVisible({ timeout: 15_000 })

    await editor.type("Check out this image: ")
    await page.getByRole("button", { name: "Send" }).click()

    const imageLink = page.locator(".markdown-content p button:has-text('pasted-image-1.png')")
    await expect(imageLink).toBeVisible({ timeout: 10000 })

    const attachmentPill = page
      .getByRole("button", { name: "pasted-image-1.png", exact: true })
      .filter({ has: page.locator("img") })
    await expect(attachmentPill).toBeVisible({ timeout: 10000 })

    await expect(attachmentPill.locator("img")).toHaveAttribute("src", /https?:|\/api\//, { timeout: 15_000 })

    await imageLink.click()

    const dialog = page.getByRole("dialog")
    await expect(dialog).toBeVisible({ timeout: 10000 })
    await expect(dialog.locator("img[alt='pasted-image-1.png']")).toBeVisible({ timeout: 10000 })
  })
})
