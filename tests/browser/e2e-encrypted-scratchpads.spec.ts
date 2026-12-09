import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace } from "./helpers"

const PASSPHRASE = "correct horse battery staple"

test.describe("E2E encrypted scratchpads", () => {
  test("unlock gate, Encrypted pill, and encrypted rename", async ({ page }) => {
    await loginAndCreateWorkspace(page, "e2e-enc")

    await page.getByRole("button", { name: "New", exact: true }).click()
    await page.getByRole("menuitem", { name: /New Encrypted Scratchpad/i }).click()

    const setup = page.getByRole("dialog")
    await expect(setup.getByText("Set up encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
    await setup.locator("#e2e-passphrase").fill(PASSPHRASE)
    await setup.locator("#e2e-passphrase-confirm").fill(PASSPHRASE)
    await setup.locator("#e2e-acknowledged").check()
    const trustDevice = setup.locator("#e2e-setup-trust-device")
    if (await trustDevice.isChecked()) await trustDevice.uncheck()
    await setup.getByRole("button", { name: "Enable encryption" }).click()

    await expect(page.getByText("This scratchpad is encrypted")).toHaveCount(0)
    await expect(page.getByRole("button", { name: /End-to-end encrypted/i })).toBeVisible({ timeout: 15_000 })

    const newName = "Therapy notes"
    await page.getByRole("heading", { level: 1 }).click()
    const rename = page.getByPlaceholder("Scratchpad name")
    await rename.fill(newName)
    await rename.press("Enter")
    await expect(page.getByRole("heading", { name: newName })).toBeVisible({ timeout: 10_000 })

    await page.reload()
    await expect(page.getByText("This scratchpad is encrypted")).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole("button", { name: /^Unlock$/ }).first()).toBeVisible()

    await page
      .getByRole("button", { name: /^Unlock$/ })
      .first()
      .click()
    const unlock = page.getByRole("dialog")
    await expect(unlock.getByText("Unlock encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
    await unlock.locator("input[type='password'], input[type='text']").first().fill(PASSPHRASE)
    await unlock.getByRole("button", { name: /^Unlock$/ }).click()
    await expect(page.getByText("This scratchpad is encrypted")).toHaveCount(0, { timeout: 15_000 })
  })

  test("an attached image round-trips: encrypt on send, decrypt-and-render on view", async ({ page }) => {
    await loginAndCreateWorkspace(page, "e2e-enc-attach")

    await page.getByRole("button", { name: "New", exact: true }).click()
    await page.getByRole("menuitem", { name: /New Encrypted Scratchpad/i }).click()
    const setup = page.getByRole("dialog")
    await expect(setup.getByText("Set up encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
    await setup.locator("#e2e-passphrase").fill(PASSPHRASE)
    await setup.locator("#e2e-passphrase-confirm").fill(PASSPHRASE)
    await setup.locator("#e2e-acknowledged").check()
    const trustDevice = setup.locator("#e2e-setup-trust-device")
    if (await trustDevice.isChecked()) await trustDevice.uncheck()
    await setup.getByRole("button", { name: "Enable encryption" }).click()
    await expect(page.getByRole("button", { name: /End-to-end encrypted/i })).toBeVisible({ timeout: 15_000 })

    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    await page.evaluate(() => {
      const el = document.querySelector("[contenteditable='true']")
      if (!el) throw new Error("Editor not found")
      const png = Uint8Array.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
        0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
        0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x00, 0x03, 0x00, 0x01, 0x00,
        0x05, 0xfe, 0xd4, 0xef, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
      ])
      const file = new File([png], "screenshot.png", { type: "image/png" })
      const dt = new DataTransfer()
      dt.items.add(file)
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }))
    })
    await expect(editor.locator("span[data-type='attachment-reference']")).toBeVisible({ timeout: 15_000 })

    await page.getByRole("button", { name: "Send", exact: true }).first().click()
    await expect(editor.locator("span[data-type='attachment-reference']")).toHaveCount(0, { timeout: 15_000 })

    const image = page.locator('img[alt="pasted-image-1.png"]')
    await expect(image).toBeVisible({ timeout: 30_000 })
    await expect(image).toHaveAttribute("src", /^blob:/, { timeout: 30_000 })
  })

  test("in-stream search matches the DECRYPTED body of an unlocked encrypted message (E2EE-15)", async ({ page }) => {
    await loginAndCreateWorkspace(page, "e2e-enc-search")

    await page.getByRole("button", { name: "New", exact: true }).click()
    await page.getByRole("menuitem", { name: /New Encrypted Scratchpad/i }).click()
    const setup = page.getByRole("dialog")
    await expect(setup.getByText("Set up encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
    await setup.locator("#e2e-passphrase").fill(PASSPHRASE)
    await setup.locator("#e2e-passphrase-confirm").fill(PASSPHRASE)
    await setup.locator("#e2e-acknowledged").check()
    const trustDevice = setup.locator("#e2e-setup-trust-device")
    if (await trustDevice.isChecked()) await trustDevice.uncheck()
    await setup.getByRole("button", { name: "Enable encryption" }).click()
    await expect(page.getByRole("button", { name: /End-to-end encrypted/i })).toBeVisible({ timeout: 15_000 })

    const token = "VELVET-OTTER-SEARCHME"
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    await page.keyboard.type(`the launch codename is ${token}`)
    await page.getByRole("button", { name: "Send", exact: true }).first().click()
    await expect(page.getByText(token).first()).toBeVisible({ timeout: 20_000 })

    await page.evaluate(() => document.dispatchEvent(new Event("threa:open-stream-search")))
    const searchInput = page.getByPlaceholder("Search in conversation...")
    await expect(searchInput).toBeVisible({ timeout: 10_000 })
    await searchInput.fill(token.toLowerCase())

    await expect(page.getByText("1/1")).toBeVisible({ timeout: 10_000 })
  })
})
