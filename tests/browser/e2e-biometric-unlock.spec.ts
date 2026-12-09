import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace } from "./helpers"

const PASSPHRASE = "correct horse battery staple"

test.describe("E2E biometric unlock", () => {
  test("set up with biometric, then unlock via biometric after reload", async ({ page }) => {
    const client = await page.context().newCDPSession(page)
    await client.send("WebAuthn.enable")
    await client.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        automaticPresenceSimulation: true,
        isUserVerified: true,
        hasPrf: true,
      },
    })

    await loginAndCreateWorkspace(page, "e2e-bio")

    await page.getByRole("button", { name: "New", exact: true }).click()
    await page.getByRole("menuitem", { name: /New Encrypted Scratchpad/i }).click()
    const setup = page.getByRole("dialog")
    await expect(setup.getByText("Set up encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
    await setup.locator("#e2e-passphrase").fill(PASSPHRASE)
    await setup.locator("#e2e-passphrase-confirm").fill(PASSPHRASE)
    await setup.locator("#e2e-acknowledged").check()

    await setup.getByRole("button", { name: /Set up biometric unlock/i }).click()
    await expect(setup.getByText(/Biometric unlock enabled/i)).toBeVisible({ timeout: 10_000 })
    await setup.getByRole("button", { name: "Enable encryption" }).click()

    await expect(page.getByText("This scratchpad is encrypted")).toHaveCount(0)
    await expect(page.getByRole("button", { name: /End-to-end encrypted/i })).toBeVisible({ timeout: 15_000 })

    await page.reload()
    await expect(page.getByText("This scratchpad is encrypted")).toBeVisible({ timeout: 15_000 })

    await page
      .getByRole("button", { name: /^Unlock$/ })
      .first()
      .click()
    const bio = page.getByRole("dialog")
    await expect(bio.getByRole("heading", { name: "Unlock with biometrics" })).toBeVisible({ timeout: 10_000 })
    await bio.getByRole("button", { name: /Unlock with biometrics/i }).click()

    await expect(page.getByText("This scratchpad is encrypted")).toHaveCount(0, { timeout: 15_000 })
  })
})
