import { describe, expect, it } from "vitest"
import { AgentApprovalOptionIds, type AgentApprovalSubject } from "@threahq/types"
import { approvalOptionCopy, approvalPresentation } from "./agent-approvals"

const member = { userId: "usr_1", name: "Ada Lovelace" }
const none = { names: [], count: 0 }

describe("approvalPresentation", () => {
  it.each<[string, AgentApprovalSubject, ReturnType<typeof approvalPresentation>]>([
    [
      "removeMember",
      { kind: "removeMember", member, revokedKeys: none, messageCount: 0, channelCount: 0, dmCount: 0 },
      { approveLabel: "Remove", approveTone: "destructive", effect: "lose" },
    ],
    [
      "inviteMembers",
      { kind: "inviteMembers", emails: ["a@x.test", "b@x.test", "c@x.test"], role: "admin" },
      { approveLabel: "Invite 3", approveTone: "primary", effect: "gain" },
    ],
    [
      "changeMemberRole promote",
      { kind: "changeMemberRole", member, fromRole: "member", toRole: "admin", gainedScopes: [] },
      { approveLabel: "Make admin", approveTone: "primary", effect: "gain" },
    ],
    [
      "changeMemberRole demote",
      { kind: "changeMemberRole", member, fromRole: "owner", toRole: "member", gainedScopes: [] },
      { approveLabel: "Make member", approveTone: "primary", effect: "neutral" },
    ],
    [
      "archiveBot",
      {
        kind: "archiveBot",
        bot: { id: "bot_1", name: "Deploys" },
        revokedKeys: none,
        channelStreamIds: [],
      },
      { approveLabel: "Archive", approveTone: "destructive", effect: "lose" },
    ],
    [
      "grantKeyAdminScopes",
      {
        kind: "grantKeyAdminScopes",
        key: { id: null, name: "ci" },
        addedScopes: ["members:write"],
        alsoGrantedScopes: [],
        keptScopes: [],
        expiresAt: null,
      },
      { approveLabel: "Grant", approveTone: "primary", effect: "gain" },
    ],
    [
      "disconnectIntegration",
      { kind: "disconnectIntegration", provider: "github", accountName: "acme", repositories: none },
      { approveLabel: "Disconnect", approveTone: "destructive", effect: "lose" },
    ],
  ])("%s", (_name, subject, expected) => {
    expect(approvalPresentation(subject)).toEqual(expected)
  })
})

describe("approvalPresentation for a kind this client does not know", () => {
  it("returns null", () => {
    const subject = { kind: "transferOwnership" } as unknown as AgentApprovalSubject
    expect(approvalPresentation(subject)).toBeNull()
  })
})

describe("approvalOptionCopy", () => {
  it("names the approve button after the action but the outcome only as approved", () => {
    const presentation = approvalPresentation({
      kind: "removeMember",
      member,
      revokedKeys: none,
      messageCount: 0,
      channelCount: 0,
      dmCount: 0,
    })
    expect(approvalOptionCopy(presentation!, AgentApprovalOptionIds.APPROVE)).toEqual({
      label: "Remove",
      outcomeLabel: "Approved",
      tone: "destructive",
    })
  })
})
