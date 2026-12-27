import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import { registerPasskey } from "@/lib/crypto/passkey"
import {
  getE2eSessionState,
  lock,
  resetE2eSessionStoreCache,
  setPassphrase,
  setupNewKey,
} from "@/stores/e2e-session-store"
import {
  FAST_KDF_PARAMS,
  installFakeAuthenticator,
  installFakeE2eKeyServer,
  uninstallFakeAuthenticator,
  type FakeAuthenticator,
} from "@/test/fake-e2e-keys"
import { EncryptionSetupModal } from "./encryption-setup-modal"
import { EncryptionUnlockModal } from "./encryption-unlock-modal"

const WORKSPACE_ID = "ws_modal_test"
const USER_ID = "usr_modal_test"

let authenticator: FakeAuthenticator

beforeEach(() => {
  installFakeE2eKeyServer()
  authenticator = installFakeAuthenticator()
  vi.spyOn(useWorkspacesModule, "useCurrentWorkspaceUser").mockReturnValue(null)
})

afterEach(() => {
  resetE2eSessionStoreCache()
  uninstallFakeAuthenticator()
  vi.restoreAllMocks()
})

function status() {
  return getE2eSessionState(WORKSPACE_ID, USER_ID).status
}

async function lockedWithPasskeyAndPassphrase(): Promise<string> {
  const passkey = await registerPasskey({
    userHandle: USER_ID,
    userName: "user@example.test",
    displayName: "Test user",
    excludeCredentialIds: [],
  })
  const { recoveryCode } = await setupNewKey(WORKSPACE_ID, USER_ID, { passkey, stayUnlocked: false })
  await setPassphrase(WORKSPACE_ID, USER_ID, "correct horse battery", FAST_KDF_PARAMS)
  await lock(WORKSPACE_ID, USER_ID)
  return recoveryCode
}

function renderUnlock(onOpenChange = vi.fn()) {
  render(<EncryptionUnlockModal open workspaceId={WORKSPACE_ID} userId={USER_ID} onOpenChange={onOpenChange} />)
  return { dialog: screen.getByRole("dialog"), onOpenChange }
}

describe("EncryptionSetupModal", () => {
  it("should finish only after the recovery code is saved when set up with a passkey", async () => {
    const onOpenChange = vi.fn()
    const onSetupComplete = vi.fn()
    const user = userEvent.setup()
    render(
      <EncryptionSetupModal
        open
        workspaceId={WORKSPACE_ID}
        userId={USER_ID}
        onOpenChange={onOpenChange}
        onSetupComplete={onSetupComplete}
      />
    )

    await user.click(screen.getByRole("button", { name: "Use a passkey" }))

    const dialog = await screen.findByRole("dialog", { name: "Save your recovery code" })
    expect(within(dialog).getByTestId("e2e-recovery-code").textContent).toMatch(/^[0-9A-Z]{32}$/)
    const continueButton = within(dialog).getByRole("button", { name: "Continue" })
    expect(continueButton).toBeDisabled()
    await user.keyboard("{Escape}")
    expect(onOpenChange).not.toHaveBeenCalled()

    await user.click(within(dialog).getByLabelText("I've saved my recovery code"))
    await user.click(continueButton)

    expect({ completed: onSetupComplete.mock.calls.length, closed: onOpenChange.mock.calls }).toEqual({
      completed: 1,
      closed: [[false]],
    })
    expect(getE2eSessionState(WORKSPACE_ID, USER_ID)).toMatchObject({ status: "unlocked", deviceTrusted: true })
  })

  it("should go straight to a passphrase when the browser can't use passkeys", () => {
    uninstallFakeAuthenticator()
    render(<EncryptionSetupModal open workspaceId={WORKSPACE_ID} userId={USER_ID} onOpenChange={vi.fn()} />)

    expect(screen.queryByRole("button", { name: "Use a passkey" })).not.toBeInTheDocument()
    expect(screen.getByLabelText("Passphrase")).toBeInTheDocument()
  })
})

describe("EncryptionUnlockModal", () => {
  it("should unlock and close when the passkey answers", async () => {
    await lockedWithPasskeyAndPassphrase()
    const user = userEvent.setup()
    const { dialog, onOpenChange } = renderUnlock()

    await user.click(within(dialog).getByRole("button", { name: "Unlock with passkey" }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(status()).toBe("unlocked")
  })

  it("should stay quiet and keep every way to unlock when the passkey prompt is cancelled", async () => {
    await lockedWithPasskeyAndPassphrase()
    const user = userEvent.setup()
    const { dialog } = renderUnlock()

    authenticator.cancelNext()
    await user.click(within(dialog).getByRole("button", { name: "Unlock with passkey" }))

    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Unlock with passkey" })).toBeEnabled())
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText("Passphrase")).toBeInTheDocument()
    expect(status()).toBe("locked")
  })

  it("should show the error next to the passphrase when it is wrong", async () => {
    await lockedWithPasskeyAndPassphrase()
    const user = userEvent.setup()
    const { dialog } = renderUnlock()

    await user.type(within(dialog).getByLabelText("Passphrase"), "not the passphrase")
    await user.click(within(dialog).getByRole("button", { name: "Unlock" }))

    expect(await within(dialog).findByRole("alert")).toBeInTheDocument()
    expect(status()).toBe("locked")
  })

  it("should unlock with the recovery code when switched to it", async () => {
    const recoveryCode = await lockedWithPasskeyAndPassphrase()
    const user = userEvent.setup()
    const { dialog } = renderUnlock()

    await user.click(within(dialog).getByRole("button", { name: "Use recovery code" }))
    await user.type(within(dialog).getByLabelText("Recovery code"), recoveryCode.toLowerCase())
    await user.click(within(dialog).getByRole("button", { name: "Unlock" }))

    await waitFor(() => expect(status()).toBe("unlocked"))
  })
})
