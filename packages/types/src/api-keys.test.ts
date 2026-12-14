import { describe, expect, it } from "bun:test"
import {
  API_KEY_ADMIN_SCOPES,
  BOT_API_KEY_ELIGIBLE_SCOPES,
  USER_API_KEY_ELIGIBLE_SCOPES,
  adminApiKeyExpiryViolation,
  isApiKeyEligibleScope,
} from "./api-keys"
import { WORKSPACE_PERMISSION_SCOPES } from "./workspace-permissions"

const NOW = new Date("2026-12-01T00:00:00Z")
const days = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000)

describe("api key eligible scopes", () => {
  it("lets user keys hold admin scopes but never bot keys or workspace:owner", () => {
    for (const scope of API_KEY_ADMIN_SCOPES) {
      expect(isApiKeyEligibleScope("user", scope)).toBe(true)
      expect(isApiKeyEligibleScope("bot", scope)).toBe(false)
    }
    expect(isApiKeyEligibleScope("user", WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)).toBe(false)
    expect(isApiKeyEligibleScope("user", WORKSPACE_PERMISSION_SCOPES.BOTS_CREATE_PERSONAL)).toBe(true)
    expect(isApiKeyEligibleScope("bot", WORKSPACE_PERMISSION_SCOPES.BOTS_CREATE_PERSONAL)).toBe(false)
    expect(USER_API_KEY_ELIGIBLE_SCOPES).toEqual(expect.arrayContaining([...BOT_API_KEY_ELIGIBLE_SCOPES]))
  })
})

describe("adminApiKeyExpiryViolation", () => {
  it("ignores keys without admin scopes", () => {
    expect(adminApiKeyExpiryViolation(["messages:read"], null, NOW)).toBeNull()
  })

  it("requires an expiry of at most 90 days on admin-scoped keys", () => {
    expect(adminApiKeyExpiryViolation(["workspace:admin"], null, NOW)).toBe("ADMIN_KEY_EXPIRY_REQUIRED")
    expect(adminApiKeyExpiryViolation(["members:write"], days(91), NOW)).toBe("ADMIN_KEY_EXPIRY_TOO_LONG")
    expect(adminApiKeyExpiryViolation(["bots:manage"], days(90), NOW)).toBeNull()
  })
})
