import { describe, test, expect, spyOn, afterEach, mock } from "bun:test"
import { ConversationStatuses } from "@threahq/types"
import { ConversationRepository, type Conversation } from "@threahq/memory"
import { resolveEligibleConversation, loadConversationHighlight } from "./conversation-highlight"

const DB = {} as never
const WORKSPACE_ID = "ws_1"

function conversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "conv_x",
    workspaceId: WORKSPACE_ID,
    streamId: "chan_1",
    status: ConversationStatuses.ACTIVE,
    topicSummary: "a topic",
    ...overrides,
  } as unknown as Conversation
}

afterEach(() => mock.restore())

describe("resolveEligibleConversation — reply anchoring (roadmap 3.3)", () => {
  test("prefers the trigger's own conversation over the most-recently-active one", async () => {
    const findPrimary = spyOn(ConversationRepository, "findPrimaryByMessageId").mockResolvedValue(
      conversation({ id: "conv_trigger" })
    )
    const findByMessageIds = spyOn(ConversationRepository, "findByMessageIds").mockResolvedValue([
      conversation({ id: "conv_recent" }),
    ])

    const result = await resolveEligibleConversation(DB, {
      workspaceId: WORKSPACE_ID,
      preferMessageId: "msg_trigger",
      windowMessageIds: ["msg_a", "msg_b"],
      isEligible: () => true,
    })

    expect(result?.id).toBe("conv_trigger")
    expect(findPrimary).toHaveBeenCalledWith(DB, WORKSPACE_ID, "msg_trigger")
    expect(findByMessageIds).not.toHaveBeenCalled()
  })

  test("falls back to the most-recently-active conversation when the trigger isn't classified yet", async () => {
    spyOn(ConversationRepository, "findPrimaryByMessageId").mockResolvedValue(null)
    spyOn(ConversationRepository, "findByMessageIds").mockResolvedValue([
      conversation({ id: "conv_recent" }),
      conversation({ id: "conv_older" }),
    ])

    const result = await resolveEligibleConversation(DB, {
      workspaceId: WORKSPACE_ID,
      preferMessageId: "msg_trigger",
      windowMessageIds: ["msg_a", "msg_b"],
      isEligible: () => true,
    })

    expect(result?.id).toBe("conv_recent")
  })

  test("skips an ineligible preferred conversation and takes the first eligible in the window", async () => {
    spyOn(ConversationRepository, "findPrimaryByMessageId").mockResolvedValue(conversation({ id: "conv_trigger" }))
    spyOn(ConversationRepository, "findByMessageIds").mockResolvedValue([
      conversation({ id: "conv_recent" }),
      conversation({ id: "conv_eligible" }),
    ])

    const result = await resolveEligibleConversation(DB, {
      workspaceId: WORKSPACE_ID,
      preferMessageId: "msg_trigger",
      windowMessageIds: ["msg_a"],
      isEligible: (c) => c.id === "conv_eligible",
    })

    expect(result?.id).toBe("conv_eligible")
  })
})

describe("loadConversationHighlight — topic eligibility", () => {
  test("returns the trigger topic, ignoring a resolved or topic-less preferred conversation", async () => {
    spyOn(ConversationRepository, "findPrimaryByMessageId").mockResolvedValue(
      conversation({ id: "conv_trigger", topicSummary: "  Deploy cadence  " })
    )

    const topic = await loadConversationHighlight(DB, {
      workspaceId: WORKSPACE_ID,
      triggerMessageId: "msg_trigger",
      windowMessageIds: ["msg_a"],
    })

    expect(topic).toBe("Deploy cadence")
  })
})
