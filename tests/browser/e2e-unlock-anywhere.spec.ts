import { test, expect, type BrowserContext, type CDPSession, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, loginInNewContext, messagePosted } from "./helpers"

const PASSPHRASE = "correct horse battery staple"
const ENCRYPTED_GATE = "This scratchpad is encrypted"

async function addPrfAuthenticator(page: Page): Promise<{ client: CDPSession; authenticatorId: string }> {
  const client = await page.context().newCDPSession(page)
  await client.send("WebAuthn.enable")
  const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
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
  return { client, authenticatorId }
}

const SYNCED_PRF_SECRET = "synthetic synced passkey secret"

async function simulateSyncedPasskeyPrf(context: BrowserContext): Promise<void> {
  await context.addInitScript((secret: string) => {
    const credentials = navigator.credentials
    const realCreate = credentials.create.bind(credentials)
    const realGet = credentials.get.bind(credentials)
    const hmacKey = crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    )
    const toBytes = (source: BufferSource): Uint8Array =>
      ArrayBuffer.isView(source)
        ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
        : new Uint8Array(source)
    const toBase64Url = (bytes: Uint8Array): string =>
      btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")
    type PrfInputs = { eval?: { first: BufferSource }; evalByCredential?: Record<string, { first: BufferSource }> }
    const prfInputs = (options?: CredentialCreationOptions | CredentialRequestOptions): PrfInputs | undefined =>
      (options?.publicKey?.extensions as { prf?: PrfInputs } | undefined)?.prf

    async function withSyncedPrf(credential: Credential | null, prf: PrfInputs | undefined) {
      if (!(credential instanceof PublicKeyCredential) || !prf) return credential
      const rawId = new Uint8Array(credential.rawId)
      const salt = prf.evalByCredential?.[toBase64Url(rawId)]?.first ?? prf.eval?.first
      if (!salt) return credential
      const saltBytes = toBytes(salt)
      const input = new Uint8Array(rawId.length + saltBytes.length)
      input.set(rawId)
      input.set(saltBytes, rawId.length)
      const first = await crypto.subtle.sign("HMAC", await hmacKey, input)
      const results = credential.getClientExtensionResults()
      Object.defineProperty(credential, "getClientExtensionResults", {
        value: () => ({ ...results, prf: { enabled: true, results: { first } } }),
      })
      return credential
    }

    credentials.create = async (options) => withSyncedPrf(await realCreate(options), prfInputs(options))
    credentials.get = async (options) => withSyncedPrf(await realGet(options), prfInputs(options))
  }, SYNCED_PRF_SECRET)
}

async function setUpWithPasskeyAndSend(page: Page, secret: string): Promise<string> {
  await page.getByRole("button", { name: "New", exact: true }).click()
  await page.getByRole("menuitem", { name: /New Encrypted Scratchpad/i }).click()
  const setup = page.getByRole("dialog")
  await expect(setup.getByText("Set up encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
  await setStayUnlocked(page, "e2e-setup-trust-device", false)
  await setup.getByRole("button", { name: "Use a passkey" }).click()

  await expect(setup.getByText("Save your recovery code")).toBeVisible({ timeout: 15_000 })
  const recoveryCode = (await setup.getByTestId("e2e-recovery-code").textContent()) ?? ""
  expect(recoveryCode).toMatch(/^[0-9A-Z]{32}$/)
  await expect(setup.getByRole("button", { name: "Continue" })).toBeDisabled()
  await setup.locator("#e2e-recovery-saved").check()
  await setup.getByRole("button", { name: "Continue" }).click()
  await expect(page.getByRole("button", { name: /End-to-end encrypted/i })).toBeVisible({ timeout: 15_000 })

  await page.locator("[contenteditable='true']").click()
  await page.keyboard.type(secret)
  const persisted = messagePosted(page)
  await page.getByRole("button", { name: "Send", exact: true }).first().click()
  await expect(page.locator("[contenteditable='true']")).not.toContainText(secret, { timeout: 20_000 })
  await expect(page.getByText(secret).first()).toBeVisible({ timeout: 20_000 })
  await persisted
  return recoveryCode
}

async function openUnlockDialog(page: Page) {
  await expect(page.getByText(ENCRYPTED_GATE)).toBeVisible({ timeout: 15_000 })
  await page
    .getByRole("button", { name: /^Unlock$/ })
    .first()
    .click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("Unlock encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
  return dialog
}

function historyIndex(page: Page): Promise<number> {
  return page.evaluate(() => (window.history.state as { idx: number }).idx)
}

async function setStayUnlocked(page: Page, checkboxId: string, stayUnlocked: boolean): Promise<void> {
  const checkbox = page.locator(`#${checkboxId}`)
  if ((await checkbox.isChecked()) !== stayUnlocked) await checkbox.click()
}

test.describe("E2E unlock anywhere", () => {
  test("should unlock on every device when set up with a passkey and a recovery code", async ({ page, browser }) => {
    test.setTimeout(90_000)
    await addPrfAuthenticator(page)
    const account = await loginAndCreateWorkspace(page, "e2e-anywhere")

    const secret = `Sealed note ${account.testId}`
    const recoveryCode = await setUpWithPasskeyAndSend(page, secret)
    const scratchpadUrl = page.url()

    await page.reload()
    const passkeyUnlock = await openUnlockDialog(page)
    await setStayUnlocked(page, "e2e-unlock-trust-device", false)
    await passkeyUnlock.getByRole("button", { name: "Unlock with passkey" }).click()
    await expect(page.getByText(ENCRYPTED_GATE)).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByText(secret).first()).toBeVisible({ timeout: 20_000 })

    const other = await loginInNewContext(browser, account.email, account.name)
    try {
      await other.page.goto(scratchpadUrl)
      const recoveryUnlock = await openUnlockDialog(other.page)
      await recoveryUnlock.getByRole("button", { name: "Use recovery code" }).click()
      await recoveryUnlock.locator("#e2e-unlock-recovery-code").fill(recoveryCode.toLowerCase())
      await setStayUnlocked(other.page, "e2e-unlock-trust-device", true)
      await recoveryUnlock.getByRole("button", { name: /^Unlock$/ }).click()
      await expect(other.page.getByText(ENCRYPTED_GATE)).toHaveCount(0, { timeout: 15_000 })
      await expect(other.page.getByText(secret).first()).toBeVisible({ timeout: 20_000 })

      await other.page.locator("[data-settings-entry]").first().click()
      await other.page
        .getByRole("dialog")
        .getByRole("navigation", { name: "Settings pages" })
        .getByRole("link", { name: "Privacy & security", exact: true })
        .click()
      await other.page.getByRole("button", { name: "Set a passphrase" }).click()
      await other.page.locator("#e2e-settings-passphrase").fill(PASSPHRASE)
      await other.page.locator("#e2e-settings-passphrase-confirm").fill(PASSPHRASE)
      await other.page.getByRole("button", { name: "Save passphrase" }).click()
      await expect(other.page.getByRole("button", { name: "Change" })).toBeVisible({ timeout: 10_000 })
    } finally {
      await other.context.close()
    }

    await page.reload()
    await expect(page.getByText(ENCRYPTED_GATE)).toBeVisible({ timeout: 15_000 })
    const entryBeforeDialog = await historyIndex(page)
    const passphraseUnlock = await openUnlockDialog(page)
    await setStayUnlocked(page, "e2e-unlock-trust-device", true)
    await passphraseUnlock.locator("#e2e-unlock-passphrase").fill(PASSPHRASE)
    await passphraseUnlock.getByRole("button", { name: /^Unlock$/ }).click()
    await expect(page.getByText(secret).first()).toBeVisible({ timeout: 20_000 })
    await expect
      .poll(() => historyIndex(page), { message: "closing the dialog should step back over its history entry" })
      .toBe(entryBeforeDialog)

    await page.reload()
    await expect(page.getByText(secret).first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(ENCRYPTED_GATE)).toHaveCount(0)
  })

  test("should unlock on a second device with a synced passkey", async ({ page, browser }) => {
    test.setTimeout(90_000)
    await simulateSyncedPasskeyPrf(page.context())
    const authenticator = await addPrfAuthenticator(page)
    const account = await loginAndCreateWorkspace(page, "e2e-synced")
    const secret = `Synced note ${account.testId}`
    await setUpWithPasskeyAndSend(page, secret)
    const scratchpadUrl = page.url()
    const { credentials } = await authenticator.client.send("WebAuthn.getCredentials", {
      authenticatorId: authenticator.authenticatorId,
    })
    expect(credentials).toHaveLength(1)

    const other = await loginInNewContext(browser, account.email, account.name)
    try {
      await simulateSyncedPasskeyPrf(other.context)
      const synced = await addPrfAuthenticator(other.page)
      await synced.client.send("WebAuthn.addCredential", {
        authenticatorId: synced.authenticatorId,
        credential: credentials[0]!,
      })

      await other.page.goto(scratchpadUrl)
      const unlock = await openUnlockDialog(other.page)
      await unlock.getByRole("button", { name: "Unlock with passkey" }).click()
      await expect(other.page.getByText(ENCRYPTED_GATE)).toHaveCount(0, { timeout: 15_000 })
      await expect(other.page.getByText(secret).first()).toBeVisible({ timeout: 20_000 })
    } finally {
      await other.context.close()
    }
  })
})
