import { describe, test, expect } from "bun:test"
import {
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_ROLE_DEFINITIONS,
  WORKSPACE_ROLE_SLUGS,
  parseJwtPermissions,
  rolesGrant,
} from "./workspace-permissions"

function getRole(slug: string) {
  const role = WORKSPACE_ROLE_DEFINITIONS.find((r) => r.slug === slug)
  if (!role) throw new Error(`Role ${slug} not found`)
  return role
}

describe("WORKSPACE_ROLE_DEFINITIONS", () => {
  test("guest permissions are member permissions minus workspace:browse and bots:create:personal", () => {
    expect([...getRole(WORKSPACE_ROLE_SLUGS.GUEST).permissions]).toEqual([
      "messages:search",
      "streams:read",
      "streams:write",
      "messages:read",
      "messages:write",
      "users:read",
      "memos:read",
      "attachments:read",
      "attachments:write",
      "labels:read",
      "labels:write",
      "docs:read",
      "docs:write",
      "audit:read",
      "delegations:read",
      "delegations:write",
    ])
  })

  test("owner ⊇ admin ⊇ member", () => {
    const owner = new Set(getRole(WORKSPACE_ROLE_SLUGS.OWNER).permissions)
    const admin = new Set(getRole(WORKSPACE_ROLE_SLUGS.ADMIN).permissions)
    const member = new Set(getRole(WORKSPACE_ROLE_SLUGS.MEMBER).permissions)

    for (const slug of member) expect(admin.has(slug)).toBe(true)
    for (const slug of admin) expect(owner.has(slug)).toBe(true)
  })

  test("member has self-serve writes but not admin powers", () => {
    const member = getRole(WORKSPACE_ROLE_SLUGS.MEMBER)
    const slugs = new Set(member.permissions)

    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.BOTS_CREATE_PERSONAL)).toBe(true)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_WRITE)).toBe(true)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE)).toBe(true)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.LABELS_READ)).toBe(true)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.LABELS_WRITE)).toBe(true)

    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.BOTS_CREATE_SHARED)).toBe(false)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.BOTS_MANAGE)).toBe(false)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)).toBe(false)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)).toBe(false)
    expect(slugs.has(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)).toBe(false)
  })

  test("only owner holds workspace:owner", () => {
    for (const role of WORKSPACE_ROLE_DEFINITIONS) {
      const has = role.permissions.includes(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)
      expect(has).toBe(role.slug === WORKSPACE_ROLE_SLUGS.OWNER)
    }
  })

  test("absolute permission counts (member=18, admin=26, owner=27, guest=16)", () => {
    expect(getRole(WORKSPACE_ROLE_SLUGS.MEMBER).permissions).toHaveLength(18)
    expect(getRole(WORKSPACE_ROLE_SLUGS.ADMIN).permissions).toHaveLength(26)
    expect(getRole(WORKSPACE_ROLE_SLUGS.OWNER).permissions).toHaveLength(27)
    expect(getRole(WORKSPACE_ROLE_SLUGS.GUEST).permissions).toHaveLength(16)
  })
})

describe("rolesGrant", () => {
  test("true when any role in the list grants the permission", () => {
    expect(rolesGrant([WORKSPACE_ROLE_SLUGS.ADMIN], WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)).toBe(true)
    expect(rolesGrant([WORKSPACE_ROLE_SLUGS.OWNER], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)).toBe(true)
    expect(
      rolesGrant([WORKSPACE_ROLE_SLUGS.MEMBER, WORKSPACE_ROLE_SLUGS.ADMIN], WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)
    ).toBe(true)
  })

  test("false when no listed role grants the permission", () => {
    expect(rolesGrant([WORKSPACE_ROLE_SLUGS.MEMBER], WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)).toBe(false)
    expect(rolesGrant([WORKSPACE_ROLE_SLUGS.ADMIN], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)).toBe(false)
    expect(rolesGrant([], WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)).toBe(false)
  })

  test("ignores unknown role slugs (forward-compat with WorkOS roles we don't model)", () => {
    expect(rolesGrant(["unknown:role"], WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)).toBe(false)
    expect(rolesGrant(["unknown:role", WORKSPACE_ROLE_SLUGS.ADMIN], WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)).toBe(
      true
    )
  })
})

describe("parseJwtPermissions", () => {
  test("drops unknown slugs without throwing (forward-compat with WorkOS rollout drift)", () => {
    const input = [
      WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
      "future:permission",
      WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE,
      "",
    ]
    expect(parseJwtPermissions(input)).toEqual([
      WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
      WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE,
    ])
  })
})
