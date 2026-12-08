import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { AgentStepTypes, type ToolPrivacyCategory } from "@threahq/types"
import type { AgentTool } from "./agent-tool"
import { defineAgentTool } from "./agent-tool"
import {
  negotiateCapabilities,
  resolveDeliveryVerdict,
  TrustTiers,
  type SealingContext,
  type TrustTier,
} from "./negotiate-capabilities"

function makeTool(name: string, categories: readonly ToolPrivacyCategory[]): AgentTool {
  return defineAgentTool({
    name,
    description: `${name} description`,
    categories,
    inputSchema: z.object({}),
    execute: async () => ({ output: "ok" }),
    trace: {
      stepType: AgentStepTypes.WEB_SEARCH,
      formatContent: () => "",
    },
  })
}

describe("negotiateCapabilities", () => {
  const webSearch = makeTool("web_search", ["web"])
  const searchMessages = makeTool("search_messages", ["workspace"])
  const githubIssues = makeTool("github_issues", ["github", "web"])
  const reply = makeTool("send_message", ["messaging"])
  const conversationLocal = makeTool("read_attachment", [])

  test("filters on any-intersection of each tool's own categories", () => {
    const { tools } = negotiateCapabilities({
      streamPolicy: ["web"],
      tools: [webSearch, searchMessages, githubIssues],
    })
    // github_issues rides the `web` grant (public-web-class egress);
    // workspace reads drop.
    expect(tools).toEqual([webSearch, githubIssues])
  })

  test("an empty policy still passes messaging and conversation-local tools", () => {
    const { tools } = negotiateCapabilities({
      streamPolicy: [],
      tools: [webSearch, reply, conversationLocal, searchMessages],
    })
    expect(tools).toEqual([reply, conversationLocal])
  })
})

describe("resolveDeliveryVerdict", () => {
  const sealing = (overrides: Partial<SealingContext>): SealingContext => ({
    streamIsE2e: false,
    actorHasGrant: false,
    externalSealedDelivery: false,
    ...overrides,
  })
  const allTiers: TrustTier[] = [TrustTiers.FIRST_PARTY_INPROC, TrustTiers.FIRST_PARTY_ATTESTED, TrustTiers.THIRD_PARTY]

  test("an E2E stream without a grant is denied for every tier — plaintext is never mintable into E2E", () => {
    for (const trust of allTiers) {
      for (const externalSealedDelivery of [false, true]) {
        expect(
          resolveDeliveryVerdict({
            trust,
            sealing: sealing({ streamIsE2e: true, externalSealedDelivery }),
          })
        ).toEqual({ delivery: "denied", reason: "no-key-grant" })
      }
    }
  })

  test("third-party with a grant is denied while the policy switch is off — the one-line-flip pin", () => {
    expect(
      resolveDeliveryVerdict({
        trust: TrustTiers.THIRD_PARTY,
        sealing: sealing({ streamIsE2e: true, actorHasGrant: true }),
      })
    ).toEqual({ delivery: "denied", reason: "sealed-policy-disabled" })
    expect(
      resolveDeliveryVerdict({
        trust: TrustTiers.THIRD_PARTY,
        sealing: sealing({ streamIsE2e: true, actorHasGrant: true, externalSealedDelivery: true }),
      })
    ).toEqual({ delivery: "sealed" })
  })
})
