import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { createHash } from "crypto"
import type { Pool } from "pg"
import { UserApiKeyService } from "./service"
import { UserApiKeyRepository, type UserApiKeyRow } from "./repository"

afterEach(() => mock.restore())

function keyRow(overrides: Partial<UserApiKeyRow>): UserApiKeyRow {
  return {
    id: "uak_other",
    workspaceId: "ws_other",
    userId: "usr_other",
    name: "key",
    keyHash: "00".repeat(32),
    keyPrefix: "abcdefgh",
    scopes: ["messages:read"],
    apiVersion: null,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    ...overrides,
  }
}

const fakePool = {
  connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release: () => {} }),
} as unknown as Pool

const daysOut = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000)

function createAdminKey(expiresAt: Date | null) {
  return new UserApiKeyService(fakePool).createKey({
    workspaceId: "ws_1",
    userId: "usr_1",
    name: "admin agent",
    scopes: ["messages:read", "workspace:admin"],
    expiresAt,
    apiVersion: null,
  })
}

describe("UserApiKeyService admin key expiry", () => {
  test("should reject an admin-scoped key without an expiry", async () => {
    await expect(createAdminKey(null)).rejects.toMatchObject({ status: 400, code: "ADMIN_KEY_EXPIRY_REQUIRED" })
  })

  test("should reject an admin-scoped key expiring more than 90 days out", async () => {
    await expect(createAdminKey(daysOut(91))).rejects.toMatchObject({ status: 400, code: "ADMIN_KEY_EXPIRY_TOO_LONG" })
  })

  test("should create an admin-scoped key expiring in 30 days", async () => {
    const insert = spyOn(UserApiKeyRepository, "insert").mockImplementation(async (_db, params) =>
      keyRow({ id: params.id, scopes: params.scopes, expiresAt: params.expiresAt })
    )

    const { row } = await createAdminKey(daysOut(30))

    expect(row.scopes).toEqual(["messages:read", "workspace:admin"])
    expect(insert).toHaveBeenCalledTimes(1)
  })

  test("should reject adding an admin scope to a key that never expires", async () => {
    spyOn(UserApiKeyRepository, "findById").mockResolvedValue(keyRow({ id: "uak_1", userId: "usr_1" }))
    const update = spyOn(UserApiKeyRepository, "updateScopesOwned")

    await expect(
      new UserApiKeyService(fakePool).updateScopes({
        workspaceId: "ws_1",
        userId: "usr_1",
        keyId: "uak_1",
        scopes: ["members:write"],
      })
    ).rejects.toMatchObject({ status: 400, code: "ADMIN_KEY_EXPIRY_REQUIRED" })
    expect(update).not.toHaveBeenCalled()
  })

  test("should reject workspace:owner on a user key", async () => {
    await expect(
      new UserApiKeyService(fakePool).createKey({
        workspaceId: "ws_1",
        userId: "usr_1",
        name: "owner",
        scopes: ["workspace:owner"],
        expiresAt: daysOut(30),
        apiVersion: null,
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_SCOPE" })
  })
})

describe("UserApiKeyService.validateKey", () => {
  test("should touch last_used_at in the matched key's workspace when another workspace's key shares the prefix", async () => {
    const value = "threa_uk_abcdefgh-secret"
    const matched = keyRow({
      id: "uak_matched",
      workspaceId: "ws_matched",
      userId: "usr_matched",
      keyHash: createHash("sha256").update(value).digest("hex"),
    })
    spyOn(UserApiKeyRepository, "findActiveByPrefix").mockResolvedValue([keyRow({}), matched])
    const touch = spyOn(UserApiKeyRepository, "touchLastUsed").mockResolvedValue(undefined)
    const pool = {} as Pool

    const validated = await new UserApiKeyService(pool).validateKey(value)

    expect({ id: validated?.id, workspaceId: validated?.workspaceId, userId: validated?.userId }).toEqual({
      id: "uak_matched",
      workspaceId: "ws_matched",
      userId: "usr_matched",
    })
    expect(touch.mock.calls).toEqual([[pool, "ws_matched", "uak_matched"]])
  })
})
