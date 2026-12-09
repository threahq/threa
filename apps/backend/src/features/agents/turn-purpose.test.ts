import { describe, expect, it } from "bun:test"
import { AgentTriggers } from "@threahq/types"
import { resolveTurnPurpose, deriveTurnFlags, type TurnPurpose } from "./turn-purpose"

describe("resolveTurnPurpose", () => {
  it("orders draft_test above mention but below follow_up and supersede", () => {
    expect(resolveTurnPurpose({ personaDraftId: "pcd_1", followUpId: "agfu_01" })).toEqual({
      kind: "follow_up",
      followUpId: "agfu_01",
    })
    expect(resolveTurnPurpose({ personaDraftId: "pcd_1", supersedesSessionId: "agsess_prev" })).toEqual({
      kind: "supersede_rerun",
      supersedesSessionId: "agsess_prev",
      rerunContext: undefined,
    })
    expect(resolveTurnPurpose({ personaDraftId: "pcd_1", trigger: AgentTriggers.MENTION })).toEqual({
      kind: "draft_test",
      draftId: "pcd_1",
    })
  })

  it("should resolve onboarding_greeting over the mention trigger", () => {
    expect(resolveTurnPurpose({ onboardingGreeting: true, trigger: AgentTriggers.MENTION })).toEqual({
      kind: "onboarding_greeting",
    })
  })
})

describe("deriveTurnFlags", () => {
  const cases: Array<{ purpose: TurnPurpose; allow: boolean }> = [
    { purpose: { kind: "catch_up" }, allow: false },
    { purpose: { kind: "mention" }, allow: false },
    { purpose: { kind: "follow_up", followUpId: "agfu_01" }, allow: true },
    { purpose: { kind: "supersede_rerun", supersedesSessionId: "agsess_prev" }, allow: true },
    { purpose: { kind: "draft_test", draftId: "pcd_1" }, allow: false },
    { purpose: { kind: "onboarding_greeting" }, allow: false },
    { purpose: { kind: "onboarding_tour" }, allow: false },
  ]

  for (const { purpose, allow } of cases) {
    it(`${purpose.kind} → allowNoMessageOutput=${allow}`, () => {
      expect(deriveTurnFlags(purpose)).toEqual({ allowNoMessageOutput: allow })
    })
  }
})
