import { describe, expect, it } from "vitest"
import type { ThreadSummary } from "@threahq/types"
import type { SubagentCreatedEventPayload } from "@threahq/types"
import { isSubagentAuthoredMessage, resolveSubagentCardState, resolveSubagentThreadRun } from "./subagent-display"

const AGENT_AT = "2026-09-01T10:00:00.000Z"

function summary(lastReplyAt: string, actorType: "user" | "persona"): ThreadSummary {
  return {
    lastReplyAt,
    participants: [],
    latestReply: { messageId: "msg_1", actorId: "a", actorType, contentMarkdown: "…" },
  }
}

describe("resolveSubagentCardState", () => {
  it("prefers a live session over anything the patches say", () => {
    expect(resolveSubagentCardState({ status: "active", hasLiveSession: true, lastAgentMessageAt: AGENT_AT })).toBe(
      "working"
    )
  })

  it("waits when the subagent's message is the newest thing either source knows", () => {
    expect(
      resolveSubagentCardState({
        status: "active",
        hasLiveSession: false,
        lastAgentMessageAt: AGENT_AT,
        threadSummary: summary("2026-09-01T09:59:00.000Z", "persona"),
      })
    ).toBe("waiting")
  })

  it("stops waiting — but does not start spinning — once the reader replied", () => {
    expect(
      resolveSubagentCardState({
        status: "active",
        hasLiveSession: false,
        lastAgentMessageAt: AGENT_AT,
        threadSummary: summary("2026-09-01T10:05:00.000Z", "user"),
      })
    ).toBe("starting")
  })
})

describe("isSubagentAuthoredMessage", () => {
  const run = {
    subagentId: "subagent_1",
    model: "openrouter:anthropic/claude-opus-5",
    personaId: "persona_ariadne",
    startedAt: "2026-09-01T10:00:00.000Z",
    endedAt: null as string | null,
  }

  it("badges the run's persona inside an open window", () => {
    expect(
      isSubagentAuthoredMessage(run, {
        actorId: "persona_ariadne",
        actorType: "persona",
        createdAt: "2026-09-01T10:05:00.000Z",
      })
    ).toBe(true)
  })

  it("should not badge a persona message posted after the run closed", () => {
    expect(
      isSubagentAuthoredMessage(
        { ...run, endedAt: "2026-09-01T10:10:00.000Z" },
        { actorId: "persona_ariadne", actorType: "persona", createdAt: "2026-09-01T10:15:00.000Z" }
      )
    ).toBe(false)
  })
})

describe("resolveSubagentThreadRun", () => {
  const card = {
    createdAt: "2026-09-01T10:00:00.000Z",
    payload: {
      subagentId: "subagent_1",
      title: "Second opinion",
      model: "openrouter:anthropic/claude-opus-5",
      personaId: "persona_ariadne",
      threadStreamId: "stream_thread",
      createdBy: "usr_kris",
      sourceConversationId: null,
    } satisfies SubagentCreatedEventPayload,
  }

  it("leaves the window open while the run is active", () => {
    expect(resolveSubagentThreadRun({ card, orderedPatches: [] }).endedAt).toBeNull()
  })

  it("should keep the window open when an active patch follows a terminal one", () => {
    const requeued = resolveSubagentThreadRun({
      card,
      orderedPatches: [
        { at: "2026-09-01T10:10:00.000Z", status: "failed" },
        { at: "2026-09-01T10:11:00.000Z", status: "active" },
      ],
    })

    expect(requeued.endedAt).toBeNull()
  })

  it("should close the window from the run row when no patches are in reach", () => {
    const deepLinked = resolveSubagentThreadRun({
      card,
      orderedPatches: [],
      fallback: { status: "completed", statusChangedAt: "2026-09-01T10:20:00.000Z" },
    })

    expect(deepLinked.endedAt).toBe("2026-09-01T10:20:00.000Z")
  })
})
