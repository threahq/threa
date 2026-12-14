import { describe, expect, it } from "vitest"
import type { AgentApprovalSubject } from "@threahq/types"
import { approvalPresentation } from "./agent-approvals"

const member = { userId: "usr_1", name: "Ada Lovelace" }
const none = { names: [], count: 0 }

describe("approvalPresentation", () => {
  it.each<[string, AgentApprovalSubject, ReturnType<typeof approvalPresentation>]>([
    [
      "removeMember",
      { kind: "removeMember", member, revokedKeys: none, messageCount: 0, channelCount: 0, dmCount: 0 },
      { approveLabel: "Remove", approvedLabel: "Removed", approveTone: "destructive", effect: "lose" },
    ],
    [
      "inviteMembers",
      { kind: "inviteMembers", emails: ["a@x.test", "b@x.test", "c@x.test"], role: "admin" },
      { approveLabel: "Invite 3", approvedLabel: "Invited", approveTone: "primary", effect: "gain" },
    ],
    [
      "changeMemberRole promote",
      { kind: "changeMemberRole", member, fromRole: "member", toRole: "admin", gainedScopes: [] },
      { approveLabel: "Make admin", approvedLabel: "Made admin", approveTone: "primary", effect: "gain" },
    ],
    [
      "changeMemberRole demote",
      { kind: "changeMemberRole", member, fromRole: "owner", toRole: "member", gainedScopes: [] },
      { approveLabel: "Make member", approvedLabel: "Made member", approveTone: "primary", effect: "neutral" },
    ],
    [
      "archiveBot",
      {
        kind: "archiveBot",
        bot: { id: "bot_1", name: "Deploys" },
        revokedKeys: none,
        channelStreamIds: [],
        channelCount: 0,
      },
      { approveLabel: "Archive", approvedLabel: "Archived", approveTone: "destructive", effect: "lose" },
    ],
    [
      "grantKeyAdminScopes",
      {
        kind: "grantKeyAdminScopes",
        key: { id: null, name: "ci" },
        addedScopes: ["members:write"],
        keptScopes: [],
        expiresAt: null,
      },
      { approveLabel: "Grant", approvedLabel: "Granted", approveTone: "primary", effect: "gain" },
    ],
    [
      "disconnectIntegration",
      { kind: "disconnectIntegration", provider: "github", accountName: "acme", repositories: none },
      { approveLabel: "Disconnect", approvedLabel: "Disconnected", approveTone: "destructive", effect: "lose" },
    ],
  ])("%s", (_name, subject, expected) => {
    expect(approvalPresentation(subject)).toEqual(expected)
  })
})
