import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { setupIsolatedTestDatabase, setupTestDatabase } from "./setup"
import { HttpError } from "../../src/lib/errors"
import {
  createUserE2eKeysHandlers,
  UserE2eKeysService,
  type KdfParams,
  type NewUserE2eKeySlot,
} from "../../src/features/user-e2e-keys"
import { userId, workspaceId } from "../../src/lib/id"

const KDF_PARAMS: KdfParams = { algorithm: "argon2id", m: 65536, t: 3, p: 1, version: 19 }

const passkey = (credentialId: string): NewUserE2eKeySlot => ({
  kind: "passkey",
  wrappedPrivate: Buffer.from(`wrapped-by-${credentialId}`),
  credentialId,
  prfSalt: Buffer.alloc(32, 4),
  label: `Passkey ${credentialId}`,
})
const passphrase = (tag: string): NewUserE2eKeySlot => ({
  kind: "passphrase",
  wrappedPrivate: Buffer.from(`wrapped-by-passphrase-${tag}`),
  kdfSalt: Buffer.alloc(16, 1),
  kdfParams: KDF_PARAMS,
})
const recovery = (tag: string): NewUserE2eKeySlot => ({
  kind: "recovery",
  wrappedPrivate: Buffer.from(`wrapped-by-recovery-${tag}`),
  kdfSalt: Buffer.alloc(16, 2),
})

async function expectHttpError(promise: Promise<unknown>, status: number, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(HttpError)
  expect(error).toMatchObject({ status, code })
}

describe("UserE2eKeysService key ring", () => {
  let pool: Pool
  let service: UserE2eKeysService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    service = new UserE2eKeysService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  async function setup(slots: NewUserE2eKeySlot[] = [passkey("cred-a"), recovery("one")]) {
    const ws = workspaceId()
    const user = userId()
    const ring = await service.setupUserKey({ workspaceId: ws, userId: user, publicKey: Buffer.alloc(32, 7), slots })
    return { ws, user, ring }
  }

  test("should return the key and every slot when a key is set up", async () => {
    const { ws, user, ring } = await setup([passkey("cred-a"), passphrase("one"), recovery("one")])

    expect(ring.slots.map((slot) => slot.kind)).toEqual(["passkey", "passphrase", "recovery"])
    expect(ring.slots[0]).toMatchObject({
      keyId: ring.key.keyId,
      credentialId: "cred-a",
      prfSalt: Buffer.alloc(32, 4),
      label: "Passkey cred-a",
      kdfSalt: null,
      kdfParams: null,
    })
    expect(ring.slots[1]).toMatchObject({ kdfParams: KDF_PARAMS, credentialId: null, label: null })

    const active = await service.getActive(ws, user)
    expect(active?.key.keyId).toBe(ring.key.keyId)
    expect(active?.slots.map((slot) => slot.id)).toEqual(ring.slots.map((slot) => slot.id))
  })

  test("should reject setup when there is no recovery slot or no unlock slot", async () => {
    const input = { workspaceId: workspaceId(), userId: userId(), publicKey: Buffer.alloc(32, 7) }
    await expectHttpError(service.setupUserKey({ ...input, slots: [passkey("cred-a")] }), 400, "VALIDATION_ERROR")
    await expectHttpError(service.setupUserKey({ ...input, slots: [recovery("one")] }), 400, "VALIDATION_ERROR")
    await expectHttpError(
      service.setupUserKey({ ...input, slots: [passphrase("one"), passphrase("two"), recovery("one")] }),
      400,
      "VALIDATION_ERROR"
    )
    expect(await service.getActive(input.workspaceId, input.userId)).toBeNull()
  })

  test("should add a passkey and refuse the same credential twice when adding passkeys", async () => {
    const { ws, user, ring } = await setup()

    const added = await service.addSlot({
      workspaceId: ws,
      userId: user,
      keyId: ring.key.keyId,
      slot: passkey("cred-b"),
    })
    expect(added).toMatchObject({ kind: "passkey", credentialId: "cred-b" })

    await expectHttpError(
      service.addSlot({ workspaceId: ws, userId: user, keyId: ring.key.keyId, slot: passkey("cred-b") }),
      409,
      "E2E_SLOT_EXISTS"
    )
    const active = await service.getActive(ws, user)
    expect(active?.slots.filter((slot) => slot.kind === "passkey").map((slot) => slot.credentialId)).toEqual([
      "cred-a",
      "cred-b",
    ])
  })

  test("should refuse a passkey added again in its base64url spelling", async () => {
    const { ws, user, ring } = await setup()
    const handlers = createUserE2eKeysHandlers({ userE2eKeysService: service })
    const rawId = Buffer.from([251, 239, 190, 1, 2, 3])
    const addPasskey = (credentialId: string) =>
      handlers.addSlot(
        {
          workspaceId: ws,
          user: { id: user },
          body: {
            keyId: ring.key.keyId,
            slot: {
              kind: "passkey",
              wrappedPrivate: Buffer.from("wrapped").toString("base64"),
              credentialId,
              prfSalt: Buffer.alloc(32, 4).toString("base64"),
              label: "Laptop",
            },
          },
        } as unknown as Request,
        { status: () => ({ json: () => undefined }) } as unknown as Response
      )

    await addPasskey(rawId.toString("base64"))
    await expectHttpError(addPasskey(rawId.toString("base64url")), 409, "E2E_SLOT_EXISTS")
    const active = await service.getActive(ws, user)
    expect(active?.slots.filter((slot) => slot.kind === "passkey").map((slot) => slot.credentialId)).toEqual([
      "cred-a",
      rawId.toString("base64"),
    ])
  })

  test("should keep one passphrase and one recovery slot when either is replaced", async () => {
    const { ws, user, ring } = await setup([passkey("cred-a"), passphrase("old"), recovery("old")])
    const keyId = ring.key.keyId

    await service.addSlot({ workspaceId: ws, userId: user, keyId, slot: passphrase("new") })
    await service.addSlot({ workspaceId: ws, userId: user, keyId, slot: recovery("new") })

    const active = await service.getActive(ws, user)
    expect(active?.key.keyId).toBe(keyId)
    expect(
      active?.slots.filter((slot) => slot.kind !== "passkey").map((slot) => slot.wrappedPrivate.toString())
    ).toEqual(["wrapped-by-passphrase-new", "wrapped-by-recovery-new"])
  })

  test("should refuse to delete the last passkey or passphrase slot", async () => {
    const { ws, user, ring } = await setup([passkey("cred-a"), passphrase("one"), recovery("one")])
    const [passkeySlot, passphraseSlot] = ring.slots

    await service.removeSlot({ workspaceId: ws, userId: user, slotId: passkeySlot!.id })
    await expectHttpError(
      service.removeSlot({ workspaceId: ws, userId: user, slotId: passphraseSlot!.id }),
      409,
      "E2E_LAST_UNLOCK_SLOT"
    )
    const active = await service.getActive(ws, user)
    expect(active?.slots.map((slot) => slot.kind)).toEqual(["passphrase", "recovery"])
  })

  test("should refuse to delete the recovery slot", async () => {
    const { ws, user, ring } = await setup([passkey("cred-a"), passkey("cred-b"), recovery("one")])
    const recoverySlot = ring.slots.find((slot) => slot.kind === "recovery")!

    await expectHttpError(
      service.removeSlot({ workspaceId: ws, userId: user, slotId: recoverySlot.id }),
      409,
      "E2E_RECOVERY_SLOT_REQUIRED"
    )
  })

  test("should answer 404 when the slot belongs to another key", async () => {
    const mine = await setup()
    const theirs = await setup()

    await expectHttpError(
      service.removeSlot({ workspaceId: mine.ws, userId: mine.user, slotId: theirs.ring.slots[0]!.id }),
      404,
      "E2E_SLOT_NOT_FOUND"
    )
  })

  test("should refuse slot changes when the keyId is stale", async () => {
    const { ws, user, ring } = await setup()
    const fresh = await service.setupUserKey({
      workspaceId: ws,
      userId: user,
      publicKey: Buffer.alloc(32, 9),
      slots: [passkey("cred-new"), recovery("new")],
    })
    expect(fresh.key.keyId).not.toBe(ring.key.keyId)

    await expectHttpError(
      service.addSlot({ workspaceId: ws, userId: user, keyId: ring.key.keyId, slot: passkey("cred-b") }),
      409,
      "E2E_KEY_MISMATCH"
    )
    const active = await service.getActive(ws, user)
    expect(active?.slots.map((slot) => slot.credentialId)).toEqual(["cred-new", null])
  })

  test("should stop returning slots when the key is revoked", async () => {
    const { ws, user } = await setup()

    await service.revokeActive(ws, user)

    expect(await service.getActive(ws, user)).toBeNull()
    await expectHttpError(
      service.addSlot({ workspaceId: ws, userId: user, keyId: "e2ek_any", slot: passkey("cred-b") }),
      404,
      "E2E_KEY_NOT_FOUND"
    )
  })
})

const MIGRATION_PATH = resolve(import.meta.dir, "../../src/db/migrations/20261227154117_user_e2e_key_slots.sql")

describe("user_e2e_key_slots migration", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("user_e2e_key_slots")
    pool = isolated.pool
    cleanup = isolated.cleanup
    await pool.query(`
      DROP TABLE user_e2e_key_slots;
      ALTER TABLE user_e2e_keys
        ADD COLUMN encrypted_private_bundle BYTEA NOT NULL,
        ADD COLUMN kdf_salt BYTEA NOT NULL,
        ADD COLUMN kdf_params JSONB NOT NULL;
    `)
  }, 30_000)

  afterAll(async () => cleanup?.())

  test("should move each existing passphrase bundle into a passphrase slot when migrating", async () => {
    await pool.query(
      `INSERT INTO user_e2e_keys (id, user_id, workspace_id, key_id, public_key, encrypted_private_bundle, kdf_salt, kdf_params)
       VALUES ('e2ek_legacy', 'usr_legacy', 'ws_legacy', 'e2ek_legacy', '\\x07', 'legacy-bundle', '\\x0101', $1::jsonb)`,
      [JSON.stringify(KDF_PARAMS)]
    )

    await pool.query(await Bun.file(MIGRATION_PATH).text())

    const ring = await new UserE2eKeysService(pool).getActive("ws_legacy", "usr_legacy")
    expect(ring?.key.keyId).toBe("e2ek_legacy")
    expect(ring?.slots).toHaveLength(1)
    expect(ring?.slots[0]).toMatchObject({
      kind: "passphrase",
      userId: "usr_legacy",
      wrappedPrivate: Buffer.from("legacy-bundle"),
      kdfSalt: Buffer.from([1, 1]),
      kdfParams: KDF_PARAMS,
    })
    expect(ring?.slots[0]?.id).toStartWith("e2eslot_")
  })
})
