import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { E2eKeyWrapsResponse } from "@threahq/types"
import { buildWrapAad, bytesToBase64, generateStreamKey, wrapStreamKey } from "@threahq/crypto"
import { generateUIK } from "@/lib/crypto/keys"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as streamStoreModule from "@/stores/stream-store"
import { e2eKeyWrapsApi } from "@/api/e2e-key-wraps"
import { FAST_KDF_PARAMS, installFakeE2eKeyServer } from "@/test/fake-e2e-keys"
import { getE2eSessionState, lock, resetE2eSessionStoreCache, setupNewKey } from "@/stores/e2e-session-store"
import { clearStreamKeyCache } from "@/lib/crypto/stream-key-cache"
import { E2eUnlockProvider } from "./e2e-unlock-provider"
import { ComposerEncryptionNotice, StreamHeaderEncryptionAction } from "./stream-encryption-affordance"

const USER_ID = "usr_test"

let wsCounter = 0

function freshWorkspaceId(): string {
  return `ws_test_${++wsCounter}`
}

beforeEach(() => {
  installFakeE2eKeyServer()
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue(USER_ID)
  mockStreamRow(null)
})

function mockStreamRow(rootStreamId: string | null): void {
  vi.spyOn(streamStoreModule, "useStreamFromStore").mockImplementation((workspaceId, id) =>
    id && workspaceId === `ws_test_${wsCounter}`
      ? ({ id, workspaceId, rootStreamId } as unknown as ReturnType<typeof streamStoreModule.useStreamFromStore>)
      : undefined
  )
}

afterEach(() => {
  resetE2eSessionStoreCache()
  clearStreamKeyCache()
  vi.restoreAllMocks()
})

function renderWithProvider(workspaceId: string, ui: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <E2eUnlockProvider workspaceId={workspaceId}>{ui}</E2eUnlockProvider>
    </QueryClientProvider>
  )
  return { ...rendered, queryClient }
}

const STREAM_ID = "stream_test"

function nonEmptyWraps(): E2eKeyWrapsResponse {
  return {
    currentKeyGeneration: 0,
    wraps: [{ keyGeneration: 0, recipientKeyId: "e2ek_owner", recipientKind: "user", wrapEnc: "ZW5j", wrapCt: "Y3Q=" }],
    ownerUserId: USER_ID,
    liveActorRecipients: [],
  }
}

describe("StreamHeaderEncryptionAction", () => {
  it("offers setup when no key exists yet and opens the setup modal", async () => {
    const ws = freshWorkspaceId()
    renderWithProvider(ws, <StreamHeaderEncryptionAction workspaceId={ws} encrypted />)
    const setupButton = await screen.findByRole("button", { name: /set up encryption/i })
    await userEvent.click(setupButton)
    expect(await screen.findByText("Set up encrypted scratchpads")).toBeInTheDocument()
  })

  it("offers unlock for a locked stream, then unlocks with the correct passphrase", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, {
      passphrase: "correct-horse-battery-staple",
      stayUnlocked: false,
      kdfParams: FAST_KDF_PARAMS,
    })
    await lock(ws, USER_ID)

    renderWithProvider(ws, <StreamHeaderEncryptionAction workspaceId={ws} encrypted />)

    const unlockButton = await screen.findByRole("button", { name: /^unlock$/i })
    await userEvent.click(unlockButton)

    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("Unlock encrypted scratchpads")).toBeInTheDocument()

    const trustCheckbox = within(dialog).getByRole("checkbox", { name: /stay unlocked on this device/i })
    expect(trustCheckbox).toBeChecked()

    await userEvent.type(within(dialog).getByLabelText("Passphrase"), "correct-horse-battery-staple")
    await userEvent.click(within(dialog).getByRole("button", { name: /^unlock$/i }))

    await waitFor(() => expect(getE2eSessionState(ws, USER_ID).status).toBe("unlocked"))
    expect(getE2eSessionState(ws, USER_ID).deviceTrusted).toBe(true)
  })
})

describe("ComposerEncryptionNotice", () => {
  it("prompts to unlock a locked encrypted stream", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, { passphrase: "pp-correct-horse", stayUnlocked: false, kdfParams: FAST_KDF_PARAMS })
    await lock(ws, USER_ID)

    renderWithProvider(ws, <ComposerEncryptionNotice workspaceId={ws} encrypted />)

    expect(await screen.findByText(/unlock it to read and write/i)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /^unlock$/i })).toBeInTheDocument()
  })
})

describe("repair (unlocked stream missing its owner wrap)", () => {
  it("offers Finish setup when the wrap set is empty, then provisions and clears", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, { passphrase: "pp-correct-horse", stayUnlocked: false, kdfParams: FAST_KDF_PARAMS })
    await waitFor(() => expect(getE2eSessionState(ws, USER_ID).status).toBe("unlocked"))

    let stored = false
    vi.spyOn(e2eKeyWrapsApi, "get").mockImplementation(async () =>
      stored ? nonEmptyWraps() : { currentKeyGeneration: 0, wraps: [], ownerUserId: USER_ID, liveActorRecipients: [] }
    )
    const storeSpy = vi.spyOn(e2eKeyWrapsApi, "store").mockImplementation(async () => {
      stored = true
    })

    renderWithProvider(ws, <StreamHeaderEncryptionAction workspaceId={ws} encrypted streamId={STREAM_ID} />)

    const repairButton = await screen.findByRole("button", { name: /finish setup/i })
    await userEvent.click(repairButton)

    await waitFor(() => expect(storeSpy).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole("button", { name: /finish setup/i })).not.toBeInTheDocument())
  })

  it("never offers Finish setup in a thread, whose empty wrap set is by design", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, { passphrase: "pp-correct-horse", stayUnlocked: false, kdfParams: FAST_KDF_PARAMS })
    await waitFor(() => expect(getE2eSessionState(ws, USER_ID).status).toBe("unlocked"))

    mockStreamRow("stream_root")
    const getSpy = vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
      currentKeyGeneration: 1,
      wraps: [],
      ownerUserId: USER_ID,
      liveActorRecipients: [],
    })
    const storeSpy = vi.spyOn(e2eKeyWrapsApi, "store").mockResolvedValue(undefined)

    renderWithProvider(ws, <ComposerEncryptionNotice workspaceId={ws} encrypted streamId="stream_thread" />)

    await Promise.resolve()
    await Promise.resolve()
    expect(screen.queryByRole("button", { name: /finish setup/i })).not.toBeInTheDocument()
    expect(getSpy).not.toHaveBeenCalled()
    expect(storeSpy).not.toHaveBeenCalled()
  })
})

describe("actor wrap revive (live actor key missing its wrap)", () => {
  it("silently re-wraps the current SSK to the stale actor key when the unlocked owner views the stream", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, { passphrase: "pp-correct-horse", stayUnlocked: false, kdfParams: FAST_KDF_PARAMS })
    await waitFor(() => expect(getE2eSessionState(ws, USER_ID).status).toBe("unlocked"))
    const session = getE2eSessionState(ws, USER_ID)

    const ssk = generateStreamKey()
    const eik = await generateUIK()
    const ownerWrap = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: session.publicKey!,
      aad: buildWrapAad({ streamId: STREAM_ID, keyGeneration: 0, recipientKeyId: session.keyId! }),
    })
    vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
      currentKeyGeneration: 0,
      wraps: [
        {
          keyGeneration: 0,
          recipientKeyId: session.keyId!,
          recipientKind: "user",
          wrapEnc: bytesToBase64(ownerWrap.enc),
          wrapCt: bytesToBase64(ownerWrap.ct),
        },
      ],
      ownerUserId: USER_ID,
      liveActorRecipients: [
        { recipientKeyId: "eik_fresh", recipientKind: "enclave", publicKey: bytesToBase64(eik.publicKey) },
      ],
    })
    const reviveSpy = vi.spyOn(e2eKeyWrapsApi, "reviveActorWraps").mockResolvedValue(undefined)

    renderWithProvider(ws, <StreamHeaderEncryptionAction workspaceId={ws} encrypted streamId={STREAM_ID} />)

    await waitFor(() => expect(reviveSpy).toHaveBeenCalledTimes(1))
    const [, , input] = reviveSpy.mock.calls[0]!
    expect(input.keyGeneration).toBe(0)
    expect(input.wraps.map((w) => w.recipientKeyId)).toEqual(["eik_fresh"])
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })

  it("heals against the root when the owner is viewing a thread", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, { passphrase: "pp-correct-horse", stayUnlocked: false, kdfParams: FAST_KDF_PARAMS })
    await waitFor(() => expect(getE2eSessionState(ws, USER_ID).status).toBe("unlocked"))
    const session = getE2eSessionState(ws, USER_ID)

    const ROOT_ID = "stream_root_heal"
    mockStreamRow(ROOT_ID)

    const ssk = generateStreamKey()
    const eik = await generateUIK()
    const ownerWrap = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: session.publicKey!,
      aad: buildWrapAad({ streamId: ROOT_ID, keyGeneration: 0, recipientKeyId: session.keyId! }),
    })
    const getSpy = vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
      currentKeyGeneration: 0,
      wraps: [
        {
          keyGeneration: 0,
          recipientKeyId: session.keyId!,
          recipientKind: "user",
          wrapEnc: bytesToBase64(ownerWrap.enc),
          wrapCt: bytesToBase64(ownerWrap.ct),
        },
      ],
      ownerUserId: USER_ID,
      liveActorRecipients: [
        { recipientKeyId: "eik_fresh", recipientKind: "enclave", publicKey: bytesToBase64(eik.publicKey) },
      ],
    })
    const reviveSpy = vi.spyOn(e2eKeyWrapsApi, "reviveActorWraps").mockResolvedValue(undefined)

    renderWithProvider(ws, <StreamHeaderEncryptionAction workspaceId={ws} encrypted streamId="stream_thread_heal" />)

    await waitFor(() => expect(reviveSpy).toHaveBeenCalledTimes(1))
    expect(getSpy.mock.calls.every(([, streamId]) => streamId === ROOT_ID)).toBe(true)
    const [, reviveStreamId, input] = reviveSpy.mock.calls[0]!
    expect(reviveStreamId).toBe(ROOT_ID)
    expect(input.wraps.map((w) => w.recipientKeyId)).toEqual(["eik_fresh"])
  })

  it("should re-wrap to an actor key that rotated while the tab was open when the wraps query refetches", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, { passphrase: "pp-correct-horse", stayUnlocked: false, kdfParams: FAST_KDF_PARAMS })
    await waitFor(() => expect(getE2eSessionState(ws, USER_ID).status).toBe("unlocked"))
    const session = getE2eSessionState(ws, USER_ID)

    const ssk = generateStreamKey()
    const eik = await generateUIK()
    const ownerWrap = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: session.publicKey!,
      aad: buildWrapAad({ streamId: STREAM_ID, keyGeneration: 0, recipientKeyId: session.keyId! }),
    })
    const base = {
      currentKeyGeneration: 0,
      wraps: [
        {
          keyGeneration: 0,
          recipientKeyId: session.keyId!,
          recipientKind: "user" as const,
          wrapEnc: bytesToBase64(ownerWrap.enc),
          wrapCt: bytesToBase64(ownerWrap.ct),
        },
      ],
      ownerUserId: USER_ID,
    }
    const getSpy = vi
      .spyOn(e2eKeyWrapsApi, "get")
      .mockResolvedValueOnce({ ...base, liveActorRecipients: [] })
      .mockResolvedValue({
        ...base,
        liveActorRecipients: [
          { recipientKeyId: "eik_rotated", recipientKind: "enclave", publicKey: bytesToBase64(eik.publicKey) },
        ],
      })
    const reviveSpy = vi.spyOn(e2eKeyWrapsApi, "reviveActorWraps").mockResolvedValue(undefined)

    const { queryClient } = renderWithProvider(
      ws,
      <StreamHeaderEncryptionAction workspaceId={ws} encrypted streamId={STREAM_ID} />
    )
    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1))
    await queryClient.refetchQueries()

    await waitFor(() => expect(reviveSpy).toHaveBeenCalledTimes(1))
    const [, , input] = reviveSpy.mock.calls[0]!
    expect(input.wraps.map((w) => w.recipientKeyId)).toEqual(["eik_rotated"])
  })

  it("does not revive for a non-owner viewer", async () => {
    const ws = freshWorkspaceId()
    await setupNewKey(ws, USER_ID, { passphrase: "pp-correct-horse", stayUnlocked: false, kdfParams: FAST_KDF_PARAMS })
    await waitFor(() => expect(getE2eSessionState(ws, USER_ID).status).toBe("unlocked"))

    const getSpy = vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
      currentKeyGeneration: 0,
      wraps: [],
      ownerUserId: "usr_someone_else",
      liveActorRecipients: [{ recipientKeyId: "eik_fresh", recipientKind: "enclave", publicKey: "AA==" }],
    })
    const reviveSpy = vi.spyOn(e2eKeyWrapsApi, "reviveActorWraps")

    renderWithProvider(ws, <StreamHeaderEncryptionAction workspaceId={ws} encrypted streamId={STREAM_ID} />)

    await waitFor(() => expect(getSpy).toHaveBeenCalled())
    expect(reviveSpy).not.toHaveBeenCalled()
  })
})
