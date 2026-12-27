import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  addPasskey,
  getE2eSessionState,
  getE2eUnlockSlots,
  loadE2eKeyForUser,
  lock,
  regenerateRecoveryCode,
  removeSlot,
  requireUnlockedPrivateKey,
  resetE2eSessionStoreCache,
  setPassphrase,
  setupNewKey,
  unlockWithPasskey,
  unlockWithPassphrase,
  unlockWithRecoveryCode,
} from "./e2e-session-store"
import { e2eKeysApi } from "@/api/e2e-keys"
import { bytesToBase64 } from "@threahq/crypto"
import { PasskeyCancelledError, registerPasskey } from "@/lib/crypto/passkey"
import { InvalidRecoveryCodeError } from "@/lib/crypto/recovery-code"
import { generateUIK, WRONG_IDENTITY_KEY_MESSAGE } from "@/lib/crypto/keys"
import { db } from "@/db"
import {
  FAST_KDF_PARAMS,
  installFakeAuthenticator,
  installFakeE2eKeyServer,
  uninstallFakeAuthenticator,
  type FakeAuthenticator,
  type FakeE2eKeyServer,
} from "@/test/fake-e2e-keys"

const WORKSPACE_ID = "ws_test"
const USER_ID = "usr_test"
const ROW_ID = `${WORKSPACE_ID}:${USER_ID}`

let server: FakeE2eKeyServer
let authenticator: FakeAuthenticator

beforeEach(() => {
  server = installFakeE2eKeyServer()
  authenticator = installFakeAuthenticator()
})

afterEach(async () => {
  resetE2eSessionStoreCache()
  await Promise.all([db.e2eKeys.clear(), db.e2eDeviceKeys.clear()])
  uninstallFakeAuthenticator()
  vi.restoreAllMocks()
})

async function reload(): Promise<void> {
  resetE2eSessionStoreCache()
  await loadE2eKeyForUser(WORKSPACE_ID, USER_ID)
}

function newPasskey() {
  return registerPasskey({
    userHandle: USER_ID,
    userName: "user@example.test",
    displayName: "Test user",
    excludeCredentialIds: [],
  })
}

function setupWithPassphrase(passphrase: string, stayUnlocked = false) {
  return setupNewKey(WORKSPACE_ID, USER_ID, { passphrase, stayUnlocked, kdfParams: FAST_KDF_PARAMS })
}

function status() {
  return getE2eSessionState(WORKSPACE_ID, USER_ID).status
}

describe("e2e session store — key ring", () => {
  it("should report no-key when the server has no active key", async () => {
    await loadE2eKeyForUser(WORKSPACE_ID, USER_ID)
    expect(status()).toBe("no-key")
  })

  it("should unlock with the passkey after a reload when set up with a passkey", async () => {
    const result = await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: false })
    expect(result.recoveryCode).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/)
    expect(server.ring?.slots.map((slot) => slot.kind).sort()).toEqual(["passkey", "recovery"])

    await reload()
    expect(status()).toBe("locked")
    await unlockWithPasskey(WORKSPACE_ID, USER_ID, { stayUnlocked: false })

    expect(status()).toBe("unlocked")
    expect(() => requireUnlockedPrivateKey(WORKSPACE_ID, USER_ID)).not.toThrow()
  })

  it("should unwrap the slot of whichever passkey answers when the ring has two", async () => {
    await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: false })
    await addPasskey(WORKSPACE_ID, USER_ID, await newPasskey())
    const [first, second] = authenticator.credentials.map((credential) => bytesToBase64(credential.rawId))

    for (const credentialId of [second, first]) {
      await reload()
      authenticator.choose(credentialId!)
      await unlockWithPasskey(WORKSPACE_ID, USER_ID, { stayUnlocked: false })
      expect(status()).toBe("unlocked")
    }
    const lastRequest = vi.mocked(navigator.credentials.get).mock.lastCall?.[0]
    expect(lastRequest?.publicKey?.allowCredentials).toHaveLength(2)
  })

  it("should evaluate the PRF with an assertion when registration returns no PRF output", async () => {
    authenticator.prfAtCreate = false
    await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: false })

    await reload()
    await unlockWithPasskey(WORKSPACE_ID, USER_ID, { stayUnlocked: false })

    expect(status()).toBe("unlocked")
  })

  it("should stay locked without an error when the passkey prompt is cancelled", async () => {
    await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: false })
    await reload()

    authenticator.cancelNext()
    await expect(unlockWithPasskey(WORKSPACE_ID, USER_ID, { stayUnlocked: false })).rejects.toBeInstanceOf(
      PasskeyCancelledError
    )

    expect(getE2eSessionState(WORKSPACE_ID, USER_ID)).toMatchObject({ status: "locked", error: null })
    expect(getE2eUnlockSlots(WORKSPACE_ID, USER_ID).map((slot) => slot.kind)).toContain("passkey")
  })

  it("should unlock with the recovery code when it is typed with sloppy formatting", async () => {
    const { recoveryCode } = await setupWithPassphrase("correct horse battery")
    const sloppy = ` ${recoveryCode.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l")} `

    await reload()
    await unlockWithRecoveryCode(WORKSPACE_ID, USER_ID, sloppy, { stayUnlocked: false })

    expect(status()).toBe("unlocked")
  })

  it("should reject a recovery code of the wrong length before trying to unwrap", async () => {
    await setupWithPassphrase("correct horse battery")
    await reload()

    await expect(
      unlockWithRecoveryCode(WORKSPACE_ID, USER_ID, "ABCD-EFGH", { stayUnlocked: false })
    ).rejects.toBeInstanceOf(InvalidRecoveryCodeError)
    expect(status()).toBe("locked")
  })

  it("should stay locked with an error when the passphrase is wrong", async () => {
    await setupWithPassphrase("right passphrase")
    await reload()

    await expect(unlockWithPassphrase(WORKSPACE_ID, USER_ID, "wrong", { stayUnlocked: false })).rejects.toThrow()

    expect(getE2eSessionState(WORKSPACE_ID, USER_ID)).toMatchObject({ status: "locked", privateKey: null })
    expect(getE2eSessionState(WORKSPACE_ID, USER_ID).error).toBeTruthy()
  })

  it("should refuse a slot whose key is not the ring's public key", async () => {
    await setupWithPassphrase("right passphrase")
    const impostor = await generateUIK()
    server.ring = { ...server.ring!, key: { ...server.ring!.key, publicKey: bytesToBase64(impostor.publicKey) } }
    await reload()

    await expect(
      unlockWithPassphrase(WORKSPACE_ID, USER_ID, "right passphrase", { stayUnlocked: false })
    ).rejects.toThrow(WRONG_IDENTITY_KEY_MESSAGE)

    expect(getE2eSessionState(WORKSPACE_ID, USER_ID)).toMatchObject({
      status: "locked",
      privateKey: null,
      error: WRONG_IDENTITY_KEY_MESSAGE,
    })
  })

  it("should surface the server's refusal when removing the only way to unlock", async () => {
    await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: false })
    const passkeySlot = getE2eUnlockSlots(WORKSPACE_ID, USER_ID).find((slot) => slot.kind === "passkey")!

    await expect(removeSlot(WORKSPACE_ID, USER_ID, passkeySlot.id)).rejects.toMatchObject({
      code: "E2E_LAST_UNLOCK_SLOT",
    })

    expect(getE2eUnlockSlots(WORKSPACE_ID, USER_ID).map((slot) => slot.id)).toContain(passkeySlot.id)
  })

  it("should remove a passkey when another way to unlock remains", async () => {
    await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: false })
    await setPassphrase(WORKSPACE_ID, USER_ID, "a new passphrase", FAST_KDF_PARAMS)
    const passkeySlot = getE2eUnlockSlots(WORKSPACE_ID, USER_ID).find((slot) => slot.kind === "passkey")!

    await removeSlot(WORKSPACE_ID, USER_ID, passkeySlot.id)

    expect(
      getE2eUnlockSlots(WORKSPACE_ID, USER_ID)
        .map((slot) => slot.kind)
        .sort()
    ).toEqual(["passphrase", "recovery"])
    await reload()
    await unlockWithPassphrase(WORKSPACE_ID, USER_ID, "a new passphrase", { stayUnlocked: false })
    expect(status()).toBe("unlocked")
  })

  it("should unlock only with the new passphrase when it is changed", async () => {
    await setupWithPassphrase("old passphrase")
    await setPassphrase(WORKSPACE_ID, USER_ID, "new passphrase", FAST_KDF_PARAMS)
    expect(server.ring?.slots.filter((slot) => slot.kind === "passphrase")).toHaveLength(1)

    await reload()
    await expect(
      unlockWithPassphrase(WORKSPACE_ID, USER_ID, "old passphrase", { stayUnlocked: false })
    ).rejects.toThrow()
    await unlockWithPassphrase(WORKSPACE_ID, USER_ID, "new passphrase", { stayUnlocked: false })
    expect(status()).toBe("unlocked")
  })

  it("should stop the old recovery code from working when a new one is created", async () => {
    const { recoveryCode: oldCode } = await setupWithPassphrase("correct horse battery")
    const newCode = await regenerateRecoveryCode(WORKSPACE_ID, USER_ID)

    await reload()
    await expect(unlockWithRecoveryCode(WORKSPACE_ID, USER_ID, oldCode, { stayUnlocked: false })).rejects.toThrow()
    await unlockWithRecoveryCode(WORKSPACE_ID, USER_ID, newCode, { stayUnlocked: false })
    expect(status()).toBe("unlocked")
  })

  it("should pick up the server's ring when unlocking from the cached ring", async () => {
    await setupWithPassphrase("correct horse battery")
    vi.mocked(e2eKeysApi.get).mockRejectedValueOnce(new Error("offline"))
    await reload()
    const recovery = server.ring!.slots.find((slot) => slot.kind === "recovery")!
    server.ring = { ...server.ring!, slots: [...server.ring!.slots, { ...recovery, id: "e2eslot_added_elsewhere" }] }

    await unlockWithPassphrase(WORKSPACE_ID, USER_ID, "correct horse battery", { stayUnlocked: false })

    expect(status()).toBe("unlocked")
    expect(getE2eUnlockSlots(WORKSPACE_ID, USER_ID).map((slot) => slot.id)).toContain("e2eslot_added_elsewhere")
  })

  it("should re-read the ring when creating a recovery code gets no answer", async () => {
    await setupWithPassphrase("correct horse battery")
    const oldRecoveryId = server.ring!.slots.find((slot) => slot.kind === "recovery")!.id
    const addSlot = vi.mocked(e2eKeysApi.addSlot).getMockImplementation()!
    vi.mocked(e2eKeysApi.addSlot).mockImplementationOnce(async (workspaceId, input) => {
      await addSlot(workspaceId, input)
      throw new Error("connection reset")
    })

    await expect(regenerateRecoveryCode(WORKSPACE_ID, USER_ID)).rejects.toThrow("connection reset")

    const recoveryIds = getE2eUnlockSlots(WORKSPACE_ID, USER_ID)
      .filter((slot) => slot.kind === "recovery")
      .map((slot) => slot.id)
    expect(recoveryIds).toHaveLength(1)
    expect(recoveryIds).not.toContain(oldRecoveryId)
  })

  it("should refuse ring changes while locked", async () => {
    await setupWithPassphrase("correct horse battery")
    await lock(WORKSPACE_ID, USER_ID)

    await expect(regenerateRecoveryCode(WORKSPACE_ID, USER_ID)).rejects.toThrow(/Unlock/)
    expect(e2eKeysApi.addSlot).not.toHaveBeenCalled()
  })

  it("should keep a concurrent load from clobbering setupNewKey's unlocked state", async () => {
    let releaseGet: () => void = () => {}
    const getGate = new Promise<void>((resolve) => {
      releaseGet = resolve
    })
    vi.mocked(e2eKeysApi.get).mockImplementation(async () => {
      await getGate
      return server.ring
    })

    const loadPromise = loadE2eKeyForUser(WORKSPACE_ID, USER_ID)
    await setupWithPassphrase("correct horse battery")
    releaseGet()
    await loadPromise

    const state = getE2eSessionState(WORKSPACE_ID, USER_ID)
    expect(state.status).toBe("unlocked")
    expect(state.keyId).toBe(server.ring?.key.keyId)
  })
})

describe("e2e session store — stay unlocked on this device", () => {
  it("should not persist a device row when setup doesn't ask to stay unlocked", async () => {
    await setupWithPassphrase("correct horse battery")
    expect(await db.e2eDeviceKeys.get(ROW_ID)).toBeUndefined()

    await reload()
    expect(status()).toBe("locked")
  })

  it("should resume unlocked after a reload when unlocking with stay unlocked", async () => {
    await setupWithPassphrase("correct horse battery")
    await reload()
    const result = await unlockWithPassphrase(WORKSPACE_ID, USER_ID, "correct horse battery", { stayUnlocked: true })
    expect(result).toEqual({ trustRequested: true, trustPersisted: true })

    await reload()
    expect(getE2eSessionState(WORKSPACE_ID, USER_ID)).toMatchObject({ status: "unlocked", deviceTrusted: true })
  })

  it("should keep the stay-unlocked row when another method unlocks without asking to stay unlocked", async () => {
    await setupNewKey(WORKSPACE_ID, USER_ID, { passkey: await newPasskey(), stayUnlocked: true })
    await setPassphrase(WORKSPACE_ID, USER_ID, "correct horse battery", FAST_KDF_PARAMS)

    await unlockWithPassphrase(WORKSPACE_ID, USER_ID, "correct horse battery", { stayUnlocked: false })

    expect(getE2eSessionState(WORKSPACE_ID, USER_ID).deviceTrusted).toBe(true)
    await reload()
    expect(status()).toBe("unlocked")
  })

  it("should persist only an AES-GCM key and sealed bytes when staying unlocked", async () => {
    await setupWithPassphrase("correct horse battery", true)
    const row = await db.e2eDeviceKeys.get(ROW_ID)
    const storedKeyAlgorithms = Object.values(row ?? {})
      .filter((value): value is CryptoKey => value instanceof CryptoKey)
      .map((key) => key.algorithm.name)

    expect({ storedKeyAlgorithms, sealed: typeof row?.deviceWrappedPrivate }).toEqual({
      storedKeyAlgorithms: ["AES-GCM"],
      sealed: "string",
    })
  })

  it("should unlock for this session when the device row write fails", async () => {
    await setupWithPassphrase("correct horse battery")
    await reload()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(db.e2eDeviceKeys, "put").mockRejectedValue(new DOMException("quota", "QuotaExceededError"))

    const result = await unlockWithPassphrase(WORKSPACE_ID, USER_ID, "correct horse battery", { stayUnlocked: true })

    const state = getE2eSessionState(WORKSPACE_ID, USER_ID)
    expect({ result, status: state.status, error: state.error, deviceTrusted: state.deviceTrusted }).toEqual({
      result: { trustRequested: true, trustPersisted: false },
      status: "unlocked",
      error: null,
      deviceTrusted: false,
    })
  })

  it("should forget the device row when locking", async () => {
    await setupWithPassphrase("correct horse battery", true)

    await lock(WORKSPACE_ID, USER_ID)

    expect(getE2eSessionState(WORKSPACE_ID, USER_ID).deviceTrusted).toBe(false)
    expect(await db.e2eDeviceKeys.get(ROW_ID)).toBeUndefined()
    await reload()
    expect(status()).toBe("locked")
  })

  it("should forget a corrupt device row and ask to unlock", async () => {
    await setupWithPassphrase("correct horse battery", true)
    await db.e2eDeviceKeys.update(ROW_ID, { deviceWrappedPrivate: "not-valid-base64-ciphertext" })

    await reload()

    expect(status()).toBe("locked")
    expect(await db.e2eDeviceKeys.get(ROW_ID)).toBeUndefined()
  })

  it("should delete a device row left by the removed PIN unlock", async () => {
    await setupWithPassphrase("correct horse battery")
    await db.e2eDeviceKeys.put({
      id: ROW_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      keyId: server.ring!.key.keyId,
      publicKey: server.ring!.key.publicKey,
      trustedAt: new Date().toISOString(),
      ...{ pinWrappedPrivate: "legacy", pinSalt: "legacy" },
    })

    await reload()

    expect(status()).toBe("locked")
    expect(await db.e2eDeviceKeys.get(ROW_ID)).toBeUndefined()
  })

  it("should discard the device row and relock when the key was replaced elsewhere", async () => {
    await setupWithPassphrase("correct horse battery", true)
    server.ring = { ...server.ring!, key: { ...server.ring!.key, keyId: "e2ek_replaced_elsewhere" } }

    await reload()

    expect(getE2eSessionState(WORKSPACE_ID, USER_ID)).toMatchObject({ status: "locked", deviceTrusted: false })
    expect(await db.e2eDeviceKeys.get(ROW_ID)).toBeUndefined()
  })
})
