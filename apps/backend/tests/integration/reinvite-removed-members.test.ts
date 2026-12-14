import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { BotTypes, permissionsForRole, WORKSPACE_PERMISSION_SCOPES, type WorkspaceRoleSlug } from "@threahq/types"
import { InvitationService } from "../../src/features/invitations/service"
import { WorkspaceAuthzService, resolveSessionPermissions } from "../../src/features/workspace-authz"
import { PeoplePurposes, UserRepository, WorkspaceRepository, WorkspaceService } from "../../src/features/workspaces"
import { UserApiKeyService } from "../../src/features/user-api-keys"
import { BotApiKeyService, BotRepository } from "../../src/features/public-api"
import { botId, userId, workspaceId } from "../../src/lib/id"
import { setupIsolatedTestDatabase } from "./setup"

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000)

describe("inviting a removed member back", () => {
  let pool: Pool
  let cleanup: () => Promise<void>
  let invitations: InvitationService
  let authz: WorkspaceAuthzService
  const workspace = workspaceId()
  const inviter = userId()
  let personCount = 0

  beforeAll(
    async () => {
      ;({ pool, cleanup } = await setupIsolatedTestDatabase("reinvite_removed"))
      await WorkspaceRepository.insert(pool, {
        id: workspace,
        name: "Reinvite workspace",
        slug: `reinvite-${workspace}`,
        createdBy: inviter,
      })
      await UserRepository.insert(pool, {
        id: inviter,
        workspaceId: workspace,
        workosUserId: `workos_${inviter}`,
        email: `${inviter.toLowerCase()}@example.com`,
        name: "Reinvite admin",
        role: "admin",
        slug: `reinvite-admin-${inviter}`,
      })
      invitations = new InvitationService(pool, new WorkspaceService(pool, {} as never, {} as never))
      authz = new WorkspaceAuthzService({ pool })
    },
    { timeout: 120_000 }
  )

  afterAll(async () => {
    if (cleanup) await cleanup()
  })

  function nextIdentity() {
    personCount += 1
    return {
      workosUserId: `workos_returner_${personCount}`,
      email: `returner-${personCount}@example.com`,
      emailVerified: true,
      name: `Returner ${personCount}`,
    }
  }

  async function memberJoined(identity = nextIdentity(), role: WorkspaceRoleSlug = "member") {
    const user = await UserRepository.insert(pool, {
      id: userId(),
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      email: identity.email,
      name: identity.name,
      role,
      slug: `returner-${personCount}`,
    })
    await authz.applyMembershipChange({
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      roleSlugs: [role],
      status: "active",
      lastEventAt: minutesAgo(10),
    })
    return { identity, userId: user.id, role }
  }

  async function left(
    member: { identity: { workosUserId: string }; role: WorkspaceRoleSlug },
    how: "removed" | "inactive",
    at = minutesAgo(5)
  ) {
    if (how === "removed") {
      await authz.applyMembershipRemoval({
        workspaceId: workspace,
        workosUserId: member.identity.workosUserId,
        eventCreatedAt: at,
      })
    } else {
      await authz.applyMembershipChange({
        workspaceId: workspace,
        workosUserId: member.identity.workosUserId,
        roleSlugs: [member.role],
        status: "inactive",
        lastEventAt: at,
      })
    }
    return at
  }

  async function memberWhoLeft(how: "removed" | "inactive", role: WorkspaceRoleSlug = "member") {
    const member = await memberJoined(nextIdentity(), role)
    return { ...member, removedAt: await left(member, how) }
  }

  async function access(workosUserId: string) {
    const user = await UserRepository.findByWorkosUserIdInWorkspace(pool, workspace, workosUserId)
    if (!user) throw new Error(`no user row for ${workosUserId}`)
    return { userId: user.id, role: user.role, permissions: await resolveSessionPermissions(pool, workspace, user) }
  }

  function createLink() {
    return invitations.createLink({
      workspaceId: workspace,
      invitedBy: inviter,
      role: "member",
      note: null,
      maxUses: null,
      expiresAt: null,
    })
  }

  async function invite(email: string, role: "admin" | "member" = "member") {
    return invitations.sendInvitations({ workspaceId: workspace, invitedBy: inviter, emails: [email], role })
  }

  test("a removed member invited back by email returns as the same user with the invited role", async () => {
    const { identity, userId: originalId, removedAt } = await memberWhoLeft("removed")
    const before = await access(identity.workosUserId)

    const sent = await invite(identity.email, "admin")
    const invitationId = sent.sent[0]!.id
    const accepted = await invitations.acceptInvitation(invitationId, identity)
    const retried = await invitations.acceptInvitation(invitationId, identity)
    const returned = await access(identity.workosUserId)

    await authz.applyMembershipChange({
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      roleSlugs: ["admin"],
      status: "active",
      lastEventAt: new Date(),
    })
    const retriedOnceWorkosConfirms = await invitations.acceptInvitation(invitationId, identity)
    await authz.applyMembershipRemoval({
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      eventCreatedAt: removedAt,
    })
    const afterReplayedRemoval = await access(identity.workosUserId)

    expect({
      before: before.permissions,
      skipped: sent.skipped,
      accepted,
      retried,
      returned,
      retriedOnceWorkosConfirms,
      afterReplayedRemoval: afterReplayedRemoval.permissions,
    }).toEqual({
      before: null,
      skipped: [],
      accepted: { workspaceId: workspace, needsWorkosMembership: true },
      retried: { workspaceId: workspace, needsWorkosMembership: true },
      returned: { userId: originalId, role: "admin", permissions: permissionsForRole("admin") },
      retriedOnceWorkosConfirms: { workspaceId: workspace, needsWorkosMembership: false },
      afterReplayedRemoval: permissionsForRole("admin"),
    })
  })

  test("a member who left keeps authoring their messages but is no longer listed or targetable, until invited back", async () => {
    const removed = await memberWhoLeft("removed")
    const deactivated = await memberWhoLeft("inactive")
    const stayed = await memberJoined()
    const ids = [removed.userId, deactivated.userId, stayed.userId]

    async function people() {
      const [targetable, visible, authors] = await Promise.all([
        UserRepository.listByWorkspace(pool, workspace, {
          viewer: { kind: "workspace" },
          purpose: PeoplePurposes.TARGETABLE,
        }),
        UserRepository.listByWorkspace(pool, workspace, {
          viewer: { kind: "workspace" },
          purpose: PeoplePurposes.VISIBLE,
        }),
        UserRepository.findByIds(pool, workspace, ids),
      ])
      return {
        targetable: targetable.filter((u) => ids.includes(u.id)).map((u) => u.id),
        visible: visible.filter((u) => ids.includes(u.id)).map((u) => u.id),
        ended: Object.fromEntries(authors.map((u) => [u.id, u.membershipEnded ?? "member"])),
      }
    }

    const whileGone = await people()
    await invitations.acceptInvitation((await invite(removed.identity.email)).sent[0]!.id, removed.identity)
    const afterReturning = await people()

    expect({ whileGone, afterReturning }).toEqual({
      whileGone: {
        targetable: [stayed.userId],
        visible: ids,
        ended: { [removed.userId]: "removed", [deactivated.userId]: "deactivated", [stayed.userId]: "member" },
      },
      afterReturning: {
        targetable: [removed.userId, stayed.userId],
        visible: ids,
        ended: { [removed.userId]: "member", [deactivated.userId]: "deactivated", [stayed.userId]: "member" },
      },
    })
  })

  test("a member deactivated in the identity provider stays theirs to restore, not an invite's", async () => {
    const { identity } = await memberWhoLeft("inactive")
    const link = await createLink()

    expect({
      email: (await invite(identity.email)).skipped,
      link: await invitations.claimLinkByToken(link.token, identity.email),
      permissions: (await access(identity.workosUserId)).permissions,
    }).toEqual({
      email: [{ email: identity.email, reason: "already_user" }],
      link: { alreadyMember: { workspaceId: workspace } },
      permissions: null,
    })
  })

  test("an invitation or link issued before the removal does not let the person back in", async () => {
    const identity = nextIdentity()
    const oldInvite = await invite(identity.email)
    const oldLink = await createLink()
    const member = await memberJoined(identity)
    await left(member, "removed", new Date())

    const acceptOld = await invitations.acceptInvitation(oldInvite.sent[0]!.id, identity).catch((e) => e.code)
    const claimOld = await invitations.claimLinkByToken(oldLink.token, identity.email).catch((e) => e.code)
    const afterOld = (await access(identity.workosUserId)).permissions
    const resentSkipped = (await invite(identity.email)).skipped

    const newLink = await createLink()
    const claimNew = await invitations.claimLinkByToken(newLink.token, identity.email)
    const acceptNew = await invitations.acceptInvitation(claimNew.invitationId!, identity)

    expect({
      acceptOld,
      claimOld,
      afterOld,
      resentSkipped,
      acceptNew,
      afterNew: (await access(identity.workosUserId)).permissions,
    }).toEqual({
      acceptOld: "INVITATION_PREDATES_REMOVAL",
      claimOld: "INVITATION_PREDATES_REMOVAL",
      afterOld: null,
      resentSkipped: [],
      acceptNew: { workspaceId: workspace, needsWorkosMembership: true },
      afterNew: permissionsForRole("member"),
    })
  })

  test("an admin invitation from before the removal stays powerless after a member re-invite reopens them", async () => {
    const identity = nextIdentity()
    const oldAdminInvite = await invite(identity.email, "admin")
    const member = await memberJoined(identity)
    await left(member, "removed", new Date())

    const fresh = await invite(identity.email)
    const acceptFresh = await invitations.acceptInvitation(fresh.sent[0]!.id, identity)
    const acceptOld = await invitations.acceptInvitation(oldAdminInvite.sent[0]!.id, identity)
    const returned = await access(identity.workosUserId)

    expect({ acceptFresh, acceptOld, role: returned.role, permissions: returned.permissions }).toEqual({
      acceptFresh: { workspaceId: workspace, needsWorkosMembership: true },
      acceptOld: { workspaceId: workspace, needsWorkosMembership: false },
      role: "member",
      permissions: permissionsForRole("member"),
    })
  })

  test("the WorkOS invitation sent with a re-invite grants nothing until the person accepts", async () => {
    const identity = nextIdentity()
    const oldLink = await createLink()
    const member = await memberJoined(identity, "admin")
    const removedAt = await left(member, "removed", new Date())

    const sent = await invite(identity.email)
    await authz.applyMembershipChange({
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      roleSlugs: ["member"],
      status: "pending",
      lastEventAt: new Date(removedAt.getTime() + 1000),
    })
    const beforeAccepting = (await access(identity.workosUserId)).permissions
    const claimOld = await invitations.claimLinkByToken(oldLink.token, identity.email).catch((e) => e.code)
    await invitations.acceptInvitation(sent.sent[0]!.id, identity)
    const returned = await access(identity.workosUserId)

    expect({ beforeAccepting, claimOld, role: returned.role, permissions: returned.permissions }).toEqual({
      beforeAccepting: null,
      claimOld: "INVITATION_PREDATES_REMOVAL",
      role: "member",
      permissions: permissionsForRole("member"),
    })
  })

  test("an active member is still skipped by email and told they are already in by link", async () => {
    const { identity } = await memberWhoLeft("removed")
    const sent = await invite(identity.email)
    await invitations.acceptInvitation(sent.sent[0]!.id, identity)
    await authz.applyMembershipChange({
      workspaceId: workspace,
      workosUserId: identity.workosUserId,
      roleSlugs: ["member"],
      status: "active",
      lastEventAt: new Date(),
    })
    const link = await createLink()

    expect({
      email: (await invite(identity.email)).skipped,
      link: await invitations.claimLinkByToken(link.token, identity.email),
    }).toEqual({
      email: [{ email: identity.email, reason: "already_user" }],
      link: { alreadyMember: { workspaceId: workspace } },
    })
  })

  test("deactivation pauses API keys, removal revokes them, and coming back does not revive them", async () => {
    const userKeys = new UserApiKeyService(pool, authz)
    const botKeys = new BotApiKeyService(pool, userKeys)
    const member = await memberJoined()
    const userKey = await userKeys.createKey({
      workspaceId: workspace,
      userId: member.userId,
      name: "laptop",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
      expiresAt: new Date(Date.now() + 86_400_000),
      apiVersion: null,
      callingKey: null,
      sessionPermissions: null,
    })
    const bot = await BotRepository.create(pool, {
      id: botId(),
      workspaceId: workspace,
      type: BotTypes.SHARED,
      ownerUserId: null,
      slug: `minted-${personCount}`,
      name: "Minted bot",
    })
    const botKey = await botKeys.createKey({
      workspaceId: workspace,
      botId: bot.id,
      name: "minted",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
      expiresAt: new Date(Date.now() + 3_600_000),
      apiVersion: null,
      callingKey: { id: userKey.row.id, scopes: new Set(userKey.row.scopes), expiresAt: userKey.row.expiresAt },
    })
    const live = async () => ({
      userKey: await userKeys.isMintingKeyLive(workspace, userKey.row.id),
      botKey: (await botKeys.validateKey(botKey.value)) !== null,
    })
    const beforeRemoval = await live()

    const deactivatedAt = await left(member, "inactive", minutesAgo(8))
    const whileDeactivated = await live()
    await authz.applyMembershipChange({
      workspaceId: workspace,
      workosUserId: member.identity.workosUserId,
      roleSlugs: ["member"],
      status: "active",
      lastEventAt: new Date(deactivatedAt.getTime() + 60_000),
    })
    const afterReactivation = await live()

    await left(member, "removed")
    const afterRemoval = await live()

    const sent = await invite(member.identity.email)
    await invitations.acceptInvitation(sent.sent[0]!.id, member.identity)
    await authz.applyMembershipChange({
      workspaceId: workspace,
      workosUserId: member.identity.workosUserId,
      roleSlugs: ["member"],
      status: "active",
      lastEventAt: new Date(),
    })

    expect({ beforeRemoval, whileDeactivated, afterReactivation, afterRemoval, afterReturn: await live() }).toEqual({
      beforeRemoval: { userKey: true, botKey: true },
      whileDeactivated: { userKey: false, botKey: false },
      afterReactivation: { userKey: true, botKey: true },
      afterRemoval: { userKey: false, botKey: false },
      afterReturn: { userKey: false, botKey: false },
    })
  })
})
