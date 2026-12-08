import { describe, expect, test } from "bun:test"
import { WorkosOrgServiceImpl } from "./workos-org-service"

function serviceWithExistingMember(existingRole: string) {
  const roleUpdates: Array<{ membershipId: string; roleSlug: string }> = []
  const service = new WorkosOrgServiceImpl({
    apiKey: "sk_test",
    clientId: "client_test",
    redirectUri: "https://app.test/callback",
    cookiePassword: "x".repeat(32),
  })
  ;(service as unknown as { workos: unknown }).workos = {
    userManagement: {
      createOrganizationMembership: async () => {
        throw Object.assign(new Error("Already a member"), { code: "user_already_organization_member" })
      },
      listOrganizationMemberships: async () => ({ data: [{ id: "om_1", role: { slug: existingRole } }] }),
      updateOrganizationMembership: async (membershipId: string, { roleSlug }: { roleSlug: string }) => {
        roleUpdates.push({ membershipId, roleSlug })
      },
    },
  }
  return { service, roleUpdates }
}

describe("WorkosOrgServiceImpl.ensureOrganizationMembership", () => {
  test("should not demote an existing admin when accepting a shadow membership as member, and upgrade a member to admin", async () => {
    const admin = serviceWithExistingMember("admin")
    const member = serviceWithExistingMember("member")

    await admin.service.ensureOrganizationMembership({ organizationId: "org_1", userId: "user_1", roleSlug: "member" })
    await member.service.ensureOrganizationMembership({ organizationId: "org_1", userId: "user_2", roleSlug: "admin" })

    expect({ admin: admin.roleUpdates, member: member.roleUpdates }).toEqual({
      admin: [],
      member: [{ membershipId: "om_1", roleSlug: "admin" }],
    })
  })
})
