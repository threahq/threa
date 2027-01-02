import path from "node:path"
import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

for (const fixture of ["scanned-fax.pdf", "scanned-jpeg2000.pdf"]) {
  test(`${fixture} shows its page on a phone`, async ({ page }) => {
    await loginAndCreateWorkspace(page, "pdf-viewer")
    await createChannel(page, `pdf-viewer-${Date.now().toString(36)}`)
    await page.setViewportSize({ width: 390, height: 844 })

    const composer = page.locator("[data-message-composer-root]").first()
    await composer
      .locator('input[type="file"][multiple]')
      .setInputFiles(path.join(import.meta.dirname, "fixtures", fixture))
    const send = composer.getByRole("button", { name: "Send", exact: true })
    await expect(send).toBeEnabled({ timeout: 30_000 })
    await send.click()

    await page.getByRole("button", { name: new RegExp(`^${fixture} [\\d.]+ KB`) }).click({ timeout: 30_000 })
    const canvas = page.locator("[data-gallery-text-viewer] canvas")
    await expect(canvas).toBeVisible({ timeout: 30_000 })

    const darkShare = () =>
      canvas.evaluate((el: HTMLCanvasElement) => {
        const { data } = el.getContext("2d")!.getImageData(0, 0, el.width, el.height)
        let dark = 0
        for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i] < 60) dark++
        return dark / (data.length / 4)
      })
    await expect.poll(darkShare, { timeout: 15_000 }).toBeCloseTo(0.25, 1)
  })
}
