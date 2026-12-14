import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { StreamTypes, Visibilities, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { InvitationService } from "../../src/features/invitations/service"
import { WorkspaceAuthzService } from "../../src/features/workspace-authz"
import { UserRepository, WorkspaceRepository, WorkspaceService, isClaimedUser } from "../../src/features/workspaces"
import { UserApiKeyRepository } from "../../src/features/user-api-keys"
import { MessageRepository } from "../../src/features/messaging"
import { StreamMemberRepository, StreamRepository, StreamService } from "../../src/features/streams"
import { WorkspaceMemberService } from "../../src/features/workspace-members"
import { messageId, streamId, userApiKeyId, userId, workspaceId } from "../../src/lib/id"
import { setupIsolatedTestDatabase, testMessageContent } from "./setup"

describe("removal impact", () => {
  let pool: Pool
  let cleanup: () => Promise<void>
  const workspace = workspaceId()
  const admin = userId()
  const memberId = userId()
  const identity = {
    workosUserId: `workos_${memberId}`,
    email: `leaver-${memberId.toLowerCase()}@example.com`,
    emailVerified: true,
    name: "Leaver",
  }

  beforeAll(
    async () => {
      ;({ pool, cleanup } = await setupIsolatedTestDatabase("removal_impact"))
      await WorkspaceRepository.insert(pool, {
        id: workspace,
        name: "Removal impact",
        slug: `removal-${workspace}`,
        createdBy: admin,
      })
      for (const [id, name, workosUserId, email, role] of [
        [admin, "Admin", `workos_${admin}`, `${admin.toLowerCase()}@example.com`, "admin"],
        [memberId, identity.name, identity.workosUserId, identity.email, "member"],
      ] as const) {
        await UserRepository.insert(pool, {
          id,
          workspaceId: workspace,
          workosUserId,
          email,
          name,
          role,
          slug: `u-${id}`,
        })
      }
    },
    { timeout: 120_000 }
  )

  afterAll(async () => {
    if (cleanup) await cleanup()
  })

  async function insertKey(name: string) {
    return UserApiKeyRepository.insert(pool, {
      id: userApiKeyId(),
      workspaceId: workspace,
      userId: memberId,
      name,
      keyHash: `hash_${name}_${memberId}`,
      keyPrefix: name.slice(0, 8),
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
      apiVersion: null,
      expiresAt: null,
      createdByKeyId: null,
    })
  }

  async function insertStream(type: typeof StreamTypes.CHANNEL | typeof StreamTypes.DM, members: string[]) {
    const id = streamId()
    await StreamRepository.insert(pool, {
      id,
      workspaceId: workspace,
      type,
      visibility: Visibilities.PRIVATE,
      slug: type === StreamTypes.CHANNEL ? `c-${id.slice(-8)}` : undefined,
      createdBy: admin,
    })
    for (const member of members) await StreamMemberRepository.insert(pool, workspace, id, member)
    return id
  }

  async function membershipRows() {
    const result = await pool.query<{ stream_id: string; joined_at: Date }>(
      "SELECT stream_id, joined_at FROM stream_members WHERE workspace_id = $1 AND member_id = $2 ORDER BY stream_id",
      [workspace, memberId]
    )
    return result.rows
  }

  test("counts live keys, kept messages and participation, and a re-invite keeps the memberships", async () => {
    const revoked = await insertKey("old laptop")
    await pool.query("UPDATE user_api_keys SET revoked_at = NOW() WHERE id = $1", [revoked.id])
    await insertKey("ci runner")
    await insertKey("laptop")

    const general = await insertStream(StreamTypes.CHANNEL, [memberId, admin])
    await insertStream(StreamTypes.CHANNEL, [memberId])
    await insertStream(StreamTypes.CHANNEL, [admin])
    await insertStream(StreamTypes.DM, [memberId, admin])

    let sequence = 1
    const post = (authorId: string) =>
      MessageRepository.insert(pool, {
        workspaceId: workspace,
        id: messageId(),
        streamId: general,
        sequence: sequence++,
        authorId,
        authorType: "user",
        ...testMessageContent("hello"),
      })
    await post(memberId)
    await post(memberId)
    const deleted = await post(memberId)
    await MessageRepository.softDelete(pool, workspace, deleted.id)
    await post(admin)

    const streamService = new StreamService(pool)
    const members = new WorkspaceMemberService({ pool, controlPlaneClient: null, streamService })
    const target = await UserRepository.findById(pool, workspace, memberId)
    if (!target || !isClaimedUser(target)) throw new Error("member not seeded")
    const impact = await members.removalImpact(workspace, target)

    const authz = new WorkspaceAuthzService({ pool })
    await authz.applyMembershipChange({
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      roleSlugs: ["member"],
      status: "active",
      lastEventAt: new Date(Date.now() - 600_000),
    })
    const beforeRemoval = await membershipRows()
    await authz.applyMembershipRemoval({
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      eventCreatedAt: new Date(Date.now() - 300_000),
    })
    const afterRemoval = await membershipRows()
    const invitations = new InvitationService(pool, new WorkspaceService(pool, {} as never, {} as never))
    const sent = await invitations.sendInvitations({
      workspaceId: workspace,
      invitedBy: admin,
      emails: [identity.email],
      role: "member",
    })
    await invitations.acceptInvitation(sent.sent[0]!.id, identity)
    const returned = await UserRepository.findByWorkosUserIdInWorkspace(pool, workspace, identity.workosUserId)

    expect({
      impact,
      membershipsKept: afterRemoval,
      membershipsAfterReturn: await membershipRows(),
      sameUser: returned?.id,
    }).toEqual({
      impact: {
        revokedKeys: { names: ["laptop", "ci runner"], count: 2 },
        messageCount: 2,
        channelCount: 2,
        dmCount: 1,
      },
      membershipsKept: beforeRemoval,
      membershipsAfterReturn: beforeRemoval,
      sameUser: memberId,
    })
    expect(beforeRemoval).toHaveLength(3)
  })
})
