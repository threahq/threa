import { AgentTriggers, type AgentSessionRerunContext } from "@threahq/types"

export type TurnPurpose =
  | { kind: "catch_up" }
  | { kind: "mention" }
  | { kind: "follow_up"; followUpId: string }
  | { kind: "supersede_rerun"; supersedesSessionId: string; rerunContext?: AgentSessionRerunContext }
  | { kind: "draft_test"; draftId: string }
  | { kind: "subagent_kickoff"; subagentRunId: string }
  | { kind: "onboarding_greeting" }
  | { kind: "onboarding_tour" }

export function resolveTurnPurpose(payload: {
  trigger?: typeof AgentTriggers.MENTION
  supersedesSessionId?: string
  rerunContext?: AgentSessionRerunContext
  followUpId?: string
  personaDraftId?: string
  subagentRunId?: string
  onboardingGreeting?: boolean
}): TurnPurpose {
  if (payload.subagentRunId) {
    return { kind: "subagent_kickoff", subagentRunId: payload.subagentRunId }
  }
  if (payload.onboardingGreeting) {
    return { kind: "onboarding_greeting" }
  }
  if (payload.followUpId) {
    return { kind: "follow_up", followUpId: payload.followUpId }
  }
  if (payload.supersedesSessionId) {
    return {
      kind: "supersede_rerun",
      supersedesSessionId: payload.supersedesSessionId,
      rerunContext: payload.rerunContext,
    }
  }
  if (payload.personaDraftId) {
    return { kind: "draft_test", draftId: payload.personaDraftId }
  }
  if (payload.trigger === AgentTriggers.MENTION) {
    return { kind: "mention" }
  }
  return { kind: "catch_up" }
}

export function deriveTurnFlags(purpose: TurnPurpose): { allowNoMessageOutput: boolean } {
  return {
    allowNoMessageOutput: purpose.kind === "supersede_rerun" || purpose.kind === "follow_up",
  }
}
