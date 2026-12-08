import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  cacheConnectivityAuthorization,
  readCachedConnectivityAuthorization,
  readPendingConnectivityRevocations,
  tombstoneConnectivityAuthorization,
} from "./consent-cache"

const config = {
  token: "phc_test",
  host: "https://eu.posthog.test",
  userId: "usr_1",
  workspaceId: "ws_1",
  region: "eu",
}
const grantedAt = "2026-09-09T20:00:00.000Z"
const updatedAt = "2026-09-09T20:01:00.000Z"
const revokedAt = "2026-09-09T20:02:00.000Z"

describe("cached connectivity consent", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it("should preserve the grant when an unrelated preference updates", () => {
    const original = cacheConnectivityAuthorization("account_1", config, grantedAt, () => "grant_1")!
    const updated = cacheConnectivityAuthorization("account_1", config, updatedAt, () => "grant_2")
    expect(updated).toEqual({ ...original, decisionVersion: updatedAt })
    expect(readCachedConnectivityAuthorization("account_1", "ws_1")).toEqual(updated)
  })

  it("should preserve concurrent revocations for different scopes", () => {
    const otherConfig = { ...config, userId: "usr_2", workspaceId: "ws_2" }
    cacheConnectivityAuthorization("account_1", config, grantedAt, () => "grant_1")
    cacheConnectivityAuthorization("account_1", otherConfig, grantedAt, () => "grant_2")
    const originalSetItem = Storage.prototype.setItem
    let nested = false
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith("threa-connectivity-diagnostics:revocation:") && !nested) {
        nested = true
        tombstoneConnectivityAuthorization("account_1", "ws_2", "scope_2", undefined, revokedAt)
      }
      return originalSetItem.call(this, key, value)
    })

    tombstoneConnectivityAuthorization("account_1", "ws_1", "scope_1", undefined, revokedAt)

    expect({
      first: readCachedConnectivityAuthorization("account_1", "ws_1"),
      second: readCachedConnectivityAuthorization("account_1", "ws_2"),
      pending: readPendingConnectivityRevocations().sort((left, right) => left.scope.localeCompare(right.scope)),
    }).toEqual({
      first: null,
      second: null,
      pending: [
        { scope: "scope_1", consentId: "grant_1" },
        { scope: "scope_2", consentId: "grant_2" },
      ],
    })
  })

  it("should reject a stale authorization write that completes after revocation", () => {
    cacheConnectivityAuthorization("account_1", config, grantedAt, () => "grant_1")
    const originalSetItem = Storage.prototype.setItem
    let revoked = false
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.includes(":authorization:") && !revoked) {
        revoked = true
        tombstoneConnectivityAuthorization("account_1", "ws_1", "scope_1", undefined, revokedAt)
      }
      return originalSetItem.call(this, key, value)
    })

    const stale = cacheConnectivityAuthorization("account_1", config, updatedAt, () => "stale")

    expect(stale).toBeNull()
    expect(readCachedConnectivityAuthorization("account_1", "ws_1")).toBeNull()
  })
})
