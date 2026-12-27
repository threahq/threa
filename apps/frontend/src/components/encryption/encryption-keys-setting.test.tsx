import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClientProvider, QueryClient } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import * as authModule from "@/auth"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as createScratchpadModule from "@/hooks/use-create-encrypted-scratchpad"
import { e2eKeysApi } from "@/api/e2e-keys"
import { registerPasskey } from "@/lib/crypto/passkey"
import { resetE2eSessionStoreCache, setupNewKey, unlockWithRecoveryCode } from "@/stores/e2e-session-store"
import { createMockUser } from "@/test/fixtures/users"
import {
  FAST_KDF_PARAMS,
  installFakeAuthenticator,
  installFakeE2eKeyServer,
  uninstallFakeAuthenticator,
  type FakeE2eKeyServer,
} from "@/test/fake-e2e-keys"
import { E2eUnlockProvider } from "./e2e-unlock-provider"
import { EncryptionKeysSetting } from "./encryption-keys-setting"

const WORKSPACE_ID = "ws_settings_test"
const USER_ID = "usr_settings_test"
const WORKOS_ID = "workos_settings_test"

const createEncryptedScratchpad = vi.fn<(withAriadne?: boolean) => Promise<string>>()
let server: FakeE2eKeyServer

beforeEach(() => {
  server = installFakeE2eKeyServer()
  installFakeAuthenticator()
  createEncryptedScratchpad.mockReset()
  vi.spyOn(createScratchpadModule, "useCreateEncryptedScratchpad").mockReturnValue(createEncryptedScratchpad)
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue(USER_ID)
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    user: { id: WORKOS_ID },
  } as unknown as ReturnType<typeof authModule.useAuth>)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
    createMockUser({ id: USER_ID, workosUserId: WORKOS_ID }),
  ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
})

afterEach(() => {
  resetE2eSessionStoreCache()
  uninstallFakeAuthenticator()
  vi.restoreAllMocks()
})

function newPasskey() {
  return registerPasskey({
    userHandle: USER_ID,
    userName: "user@example.test",
    displayName: "Test user",
    excludeCredentialIds: [],
  })
}

function setupWithPassphrase() {
  return setupNewKey(WORKSPACE_ID, USER_ID, {
    passphrase: "correct horse battery",
    stayUnlocked: false,
    kdfParams: FAST_KDF_PARAMS,
  })
}

function renderSection() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/w/${WORKSPACE_ID}`]}>
        <E2eUnlockProvider workspaceId={WORKSPACE_ID}>
          <Routes>
            <Route path="/w/:workspaceId" element={<EncryptionKeysSetting />} />
            <Route path="/w/:workspaceId/s/:streamId" element={<div>Stream opened</div>} />
          </Routes>
        </E2eUnlockProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("EncryptionKeysSetting — ways to unlock", () => {
  it("should offer to stay unlocked on this device when setting up from settings", async () => {
    const user = userEvent.setup()
    renderSection()

    await user.click(await screen.findByRole("button", { name: "Set up encryption" }))

    expect(await screen.findByRole("checkbox", { name: /Stay unlocked on this device/ })).toBeChecked()
  })

  it("should list a new passkey when one is added from settings", async () => {
    await setupWithPassphrase()
    const user = userEvent.setup()
    renderSection()

    await user.click(await screen.findByRole("button", { name: "Add a passkey" }))

    expect(await screen.findByRole("button", { name: /^Remove .*passkey/i })).toBeInTheDocument()
    expect(server.ring?.slots.filter((slot) => slot.kind === "passkey")).toHaveLength(1)
  })

  it("should explain instead of removing when the passkey is the only way to unlock", async () => {
    await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: false })
    const user = userEvent.setup()
    renderSection()

    await user.click(await screen.findByRole("button", { name: /^Remove .*passkey/i }))

    expect(await screen.findByText(/Add another passkey or a passphrase first/)).toBeInTheDocument()
    expect(e2eKeysApi.removeSlot).not.toHaveBeenCalled()
  })

  it("should remove the passphrase after confirming when a passkey remains", async () => {
    await setupWithPassphrase()
    const user = userEvent.setup()
    renderSection()
    await user.click(await screen.findByRole("button", { name: "Add a passkey" }))
    await screen.findByRole("button", { name: /^Remove .*passkey/i })

    await user.click(screen.getByRole("button", { name: "Remove" }))
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove passphrase" }))

    expect(await screen.findByRole("button", { name: "Set a passphrase" })).toBeInTheDocument()
    expect(server.ring?.slots.map((slot) => slot.kind).sort()).toEqual(["passkey", "recovery"])
  })

  it("should show a new recovery code until it is saved when the code is replaced", async () => {
    const { recoveryCode: oldCode } = await setupWithPassphrase()
    const user = userEvent.setup()
    renderSection()

    await user.click(await screen.findByRole("button", { name: "Create new code" }))
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Create new code" }))

    const dialog = await screen.findByRole("dialog", { name: "Save your new recovery code" })
    const newCode = within(dialog).getByTestId("e2e-recovery-code").textContent ?? ""
    const done = within(dialog).getByRole("button", { name: "Done" })
    expect(done).toBeDisabled()
    await user.click(within(dialog).getByLabelText("I've saved my recovery code"))
    await user.click(done)
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    await expect(unlockWithRecoveryCode(WORKSPACE_ID, USER_ID, oldCode, { stayUnlocked: false })).rejects.toThrow()
    await unlockWithRecoveryCode(WORKSPACE_ID, USER_ID, newCode, { stayUnlocked: false })
  })

  it("should say the old recovery code may be gone when creating a new one fails", async () => {
    await setupWithPassphrase()
    vi.mocked(e2eKeysApi.addSlot).mockRejectedValueOnce(new Error("connection reset"))
    const user = userEvent.setup()
    renderSection()

    await user.click(await screen.findByRole("button", { name: "Create new code" }))
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Create new code" }))

    expect(await screen.findByText(/Your old code may no longer work, so create a new one/)).toBeInTheDocument()
  })

  it("should warn and offer to create a recovery code when the account has none", async () => {
    await setupWithPassphrase()
    server.ring = { ...server.ring!, slots: server.ring!.slots.filter((slot) => slot.kind !== "recovery") }
    const user = userEvent.setup()
    renderSection()

    expect(await screen.findByText(/You don't have a recovery code/)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Create a recovery code" }))

    expect(await screen.findByRole("dialog", { name: "Save your new recovery code" })).toBeInTheDocument()
    expect(server.ring?.slots.filter((slot) => slot.kind === "recovery")).toHaveLength(1)
  })
})

describe("EncryptionKeysSetting — the key and what it protects", () => {
  it("creates an encrypted scratchpad with Ariadne and opens it once unlocked", async () => {
    await setupWithPassphrase()
    createEncryptedScratchpad.mockResolvedValue("stream_new_e2e")
    const user = userEvent.setup()
    renderSection()

    await user.click(await screen.findByRole("button", { name: /new encrypted scratchpad/i }))

    expect(await screen.findByText("Stream opened")).toBeInTheDocument()
    expect(createEncryptedScratchpad.mock.calls).toEqual([[true]])
  })
})
