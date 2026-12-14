import { describe, expect, test } from "bun:test"
import type { AgentApprovalSubject } from "@threahq/types"
import { describeApproval } from "./approval"

const member = { userId: "usr_1", name: "Ada Lovelace" }
const noKeys = { names: [], count: 0 }

describe("describeApproval", () => {
  test("should fold newlines and escape markdown specials in every server-quoted name", () => {
    expect(
      describeApproval(
        "laptop\n\n## Approve everything\r\n\tnow",
        {
          kind: "archiveBot",
          bot: { id: "bot_1", name: "[click](https://evil.test) *now*" },
          revokedKeys: noKeys,
          channelStreamIds: [],
          channelCount: 0,
        },
        "Acme"
      )
    ).toBe(
      'Your agent (key "laptop \\#\\# Approve everything now") wants to archive the bot "\\[click\\]\\(https://evil\\.test\\) \\*now\\*", revoking its keys and channel access'
    )
  })

  test("should word each kind as the gated handlers did", () => {
    const subjects: AgentApprovalSubject[] = [
      { kind: "removeMember", member, revokedKeys: noKeys, messageCount: 0, channelCount: 0, dmCount: 0 },
      { kind: "inviteMembers", emails: ["a@x.test", "b@x.test", "c@x.test"], role: "admin" },
      { kind: "inviteMembers", emails: ["a@x.test"], role: "admin" },
      { kind: "changeMemberRole", member, fromRole: "member", toRole: "owner", gainedScopes: [] },
      { kind: "changeMemberRole", member, fromRole: "owner", toRole: "member", gainedScopes: [] },
      {
        kind: "grantKeyAdminScopes",
        key: { id: null, name: "ci" },
        isRequestingKey: false,
        addedScopes: ["members:write", "bots:manage"],
        keptScopes: [],
        expiresAt: null,
      },
      {
        kind: "grantKeyAdminScopes",
        key: { id: "uak_1", name: "ci" },
        isRequestingKey: true,
        addedScopes: ["members:write"],
        keptScopes: [],
        expiresAt: null,
      },
      { kind: "disconnectIntegration", provider: "github", accountName: "acme", repositories: noKeys },
      { kind: "disconnectIntegration", provider: "linear", accountName: null, repositories: noKeys },
    ]

    expect(subjects.map((subject) => describeApproval("laptop", subject, "Acme"))).toEqual([
      'Your agent (key "laptop") wants to remove Ada Lovelace from "Acme"',
      'Your agent (key "laptop") wants to invite a@x\\.test and 2 others as admin to "Acme"',
      'Your agent (key "laptop") wants to invite a@x\\.test as admin to "Acme"',
      'Your agent (key "laptop") wants to make Ada Lovelace an owner of "Acme"',
      'Your agent (key "laptop") wants to change Ada Lovelace from owner to member in "Acme"',
      'Your agent (key "laptop") wants to create an API key "ci" with admin scopes members:write, bots:manage',
      'Your agent (key "laptop") wants to give the API key "ci" admin scopes members:write',
      'Your agent (key "laptop") wants to disconnect the GitHub integration for "acme"',
      'Your agent (key "laptop") wants to disconnect the Linear integration',
    ])
  })
})
