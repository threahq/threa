import { describe, expect, spyOn, test } from "bun:test"
import { NotFoundException } from "@workos-inc/node"
import { WorkosOrgServiceImpl } from "./workos-org-service"

function serviceWithOrgLookup(getOrganizationByExternalId: () => Promise<{ id: string }>) {
  const service = new WorkosOrgServiceImpl({
    apiKey: "sk_test",
    clientId: "client_test",
    redirectUri: "https://app.test/callback",
    cookiePassword: "x".repeat(32),
  })
  ;(service as unknown as { workos: unknown }).workos = { organizations: { getOrganizationByExternalId } }
  return service
}

describe("WorkosOrgServiceImpl.getOrganizationByExternalId", () => {
  test("should return null when WorkOS reports the organization as not found", async () => {
    const service = serviceWithOrgLookup(async () => {
      throw new NotFoundException({ path: "/organizations/external_id/ws_1", requestID: "req_1" })
    })

    expect(await service.getOrganizationByExternalId("ws_1")).toBeNull()
  })

  test("should rethrow when the lookup fails for any other reason", async () => {
    const outage = new Error("WorkOS unavailable")
    const service = serviceWithOrgLookup(async () => {
      throw outage
    })

    await expect(service.getOrganizationByExternalId("ws_1")).rejects.toBe(outage)
  })
})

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

describe("WorkosOrgServiceImpl.listMirrorEvents", () => {
  test("should keep the time WorkOS last changed the membership", async () => {
    const membership = {
      object: "organization_membership",
      id: "om_1",
      user_id: "user_1",
      organization_id: "org_1",
      organization_name: "Acme",
      status: "active",
      role: { slug: "admin" },
      custom_attributes: {},
      created_at: "2026-10-01T09:00:00.000Z",
      updated_at: "2026-10-01T10:00:00.123Z",
    }
    const event = {
      object: "event",
      id: "event_1",
      event: "organization_membership.updated",
      created_at: "2026-10-01T10:00:01.000Z",
      data: membership,
    }
    const respond = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ object: "list", data: [event], list_metadata: { before: null, after: null } })
    )
    const service = new WorkosOrgServiceImpl({
      apiKey: "sk_test",
      clientId: "client_test",
      redirectUri: "https://app.test/callback",
      cookiePassword: "x".repeat(32),
    })

    const page = await service.listMirrorEvents({}).finally(() => respond.mockRestore())

    expect(page).toEqual({
      data: [
        {
          id: "event_1",
          type: "organization_membership.updated",
          createdAt: new Date("2026-10-01T10:00:01.000Z"),
          membership: {
            id: "om_1",
            organizationId: "org_1",
            userId: "user_1",
            status: "active",
            roleSlugs: ["admin"],
            updatedAt: new Date("2026-10-01T10:00:00.123Z"),
          },
        },
      ],
      after: null,
    })
  })
})
