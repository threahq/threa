import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test"
import { createHash } from "crypto"
import type { Pool } from "pg"
import type { WorkspacePermissionSlug } from "@threahq/types"
import { UserApiKeyService, type AdminKeyApprovalRequest, type ApproveAdminKey } from "./service"
import { UserApiKeyRepository, type UserApiKeyRow } from "./repository"

afterEach(() => {
  mock.restore()
  setSystemTime()
})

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
    createdByKeyId: null,
    ...overrides,
  }
}

const fakePool = {
  connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release: () => {} }),
} as unknown as Pool

const ownerInactive = { resolveUserMembership: async () => ({ status: "inactive" as const }) }

const daysOut = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000)

function createAdminKey(expiresAt: Date | null) {
  return new UserApiKeyService(fakePool, ownerInactive).createKey({
    workspaceId: "ws_1",
    userId: "usr_1",
    name: "admin agent",
    scopes: ["messages:read", "workspace:admin"],
    expiresAt,
    apiVersion: null,
    callingKey: null,
    sessionPermissions: null,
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
    const update = spyOn(UserApiKeyRepository, "updateOwned")

    await expect(
      new UserApiKeyService(fakePool, ownerInactive).updateKey({
        workspaceId: "ws_1",
        userId: "usr_1",
        keyId: "uak_1",
        scopes: ["members:write"],
        callingKey: null,
        sessionPermissions: null,
      })
    ).rejects.toMatchObject({ status: 400, code: "ADMIN_KEY_EXPIRY_REQUIRED" })
    expect(update).not.toHaveBeenCalled()
  })

  test("should reject workspace:owner on a user key", async () => {
    await expect(
      new UserApiKeyService(fakePool, ownerInactive).createKey({
        workspaceId: "ws_1",
        userId: "usr_1",
        name: "owner",
        scopes: ["workspace:owner"],
        expiresAt: daysOut(30),
        apiVersion: null,
        callingKey: null,
        sessionPermissions: null,
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_SCOPE" })
  })
})

describe("UserApiKeyService admin scope grants", () => {
  const adminKeyRow = keyRow({
    id: "uak_1",
    workspaceId: "ws_1",
    userId: "usr_1",
    scopes: ["messages:read", "members:write"],
    expiresAt: daysOut(30),
  })
  const callingKey = {
    id: "uak_parent",
    scopes: new Set(["messages:read", "messages:write", "members:write", "bots:manage"]),
    expiresAt: daysOut(60),
  }

  function rescopeByKey(scopes: WorkspacePermissionSlug[], approve: ApproveAdminKey) {
    spyOn(UserApiKeyRepository, "isSelfOrDescendant").mockResolvedValue(true)
    spyOn(UserApiKeyRepository, "findById").mockResolvedValue(adminKeyRow)
    spyOn(UserApiKeyRepository, "updateOwned").mockImplementation(async (_db, params) =>
      keyRow({ ...adminKeyRow, scopes: params.scopes })
    )
    return new UserApiKeyService(fakePool, ownerInactive).updateKey(
      { workspaceId: "ws_1", userId: "usr_1", keyId: "uak_1", scopes, callingKey, sessionPermissions: null },
      approve
    )
  }

  test("should not ask for approval when a key keeps or drops the admin scopes a key already has", async () => {
    const approve = mock(async () => undefined)

    await rescopeByKey(["messages:read", "messages:write", "members:write"], approve)
    await rescopeByKey(["messages:read"], approve)

    expect(approve).not.toHaveBeenCalled()
  })

  test("should ask for approval naming only the admin scopes a key adds, and the key it adds them to", async () => {
    const approve = mock(async (_request: AdminKeyApprovalRequest) => undefined)

    await rescopeByKey(["messages:read", "members:write", "bots:manage"], approve)

    expect(approve.mock.calls).toEqual([
      [
        {
          id: adminKeyRow.id,
          name: adminKeyRow.name,
          addedScopes: ["bots:manage"],
          alsoGrantedScopes: [],
          keptScopes: ["messages:read", "members:write"],
          expiresAt: adminKeyRow.expiresAt,
        },
      ],
    ])
  })

  test("should ask for approval of a new key with its requested scopes and expiry, before creating it", async () => {
    const expiresAt = daysOut(30)
    const approve = mock(async (_request: AdminKeyApprovalRequest) => {
      throw new Error("denied")
    })

    await expect(
      new UserApiKeyService(fakePool, ownerInactive).createKey(
        {
          workspaceId: "ws_1",
          userId: "usr_1",
          name: "agent",
          scopes: ["messages:read", "members:write"],
          expiresAt,
          apiVersion: null,
          callingKey,
          sessionPermissions: null,
        },
        approve
      )
    ).rejects.toThrow("denied")

    expect(approve.mock.calls).toEqual([
      [
        {
          id: null,
          name: "agent",
          addedScopes: ["members:write"],
          alsoGrantedScopes: ["messages:read"],
          keptScopes: [],
          expiresAt,
        },
      ],
    ])
  })

  test("should refuse a session granting an admin scope its user does not hold", async () => {
    const insert = spyOn(UserApiKeyRepository, "insert")
    const create = (sessionPermissions: Set<string>) =>
      new UserApiKeyService(fakePool, ownerInactive).createKey({
        workspaceId: "ws_1",
        userId: "usr_1",
        name: "agent",
        scopes: ["messages:read", "workspace:admin"],
        expiresAt: daysOut(30),
        apiVersion: null,
        callingKey: null,
        sessionPermissions,
      })

    await expect(create(new Set(["messages:read", "bots:manage"]))).rejects.toMatchObject({
      status: 403,
      code: "SCOPE_NOT_HELD",
    })
    expect(insert).not.toHaveBeenCalled()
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

    const validated = await new UserApiKeyService(pool, ownerInactive).validateKey(value)

    expect({ id: validated?.id, workspaceId: validated?.workspaceId, userId: validated?.userId }).toEqual({
      id: "uak_matched",
      workspaceId: "ws_matched",
      userId: "usr_matched",
    })
    expect(touch.mock.calls).toEqual([[pool, "ws_matched", "uak_matched"]])
  })

  test("should coalesce repeated last_used_at updates for the same key within a minute", async () => {
    setSystemTime(new Date("2026-12-22T12:00:00Z"))
    const value = "threa_uk_abcdefgh-secret"
    const matched = keyRow({
      id: "uak_matched",
      workspaceId: "ws_matched",
      userId: "usr_matched",
      keyHash: createHash("sha256").update(value).digest("hex"),
    })
    spyOn(UserApiKeyRepository, "findActiveByPrefix").mockResolvedValue([matched])
    const touch = spyOn(UserApiKeyRepository, "touchLastUsed").mockResolvedValue(undefined)
    const service = new UserApiKeyService({} as Pool, ownerInactive)

    await service.validateKey(value)
    await service.validateKey(value)
    expect(touch).toHaveBeenCalledTimes(1)

    setSystemTime(new Date("2026-12-22T12:01:00Z"))
    await service.validateKey(value)
    expect(touch).toHaveBeenCalledTimes(2)
  })
})
