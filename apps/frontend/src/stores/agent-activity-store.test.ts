import { describe, expect, it, beforeEach } from "vitest"
import type { ActiveAgentSession } from "@threahq/types"
import {
  seedAgentActivity,
  upsertAgentSession,
  clearAgentSession,
  removeAgentSession,
  getAgentActivityForStream,
  getAgentActivityForAnchor,
  getAgentSession,
  updateAgentSessionProgress,
  reconcileAgentActivityFromStreamEvents,
  agentActivityStreamContext,
  resetAgentActivityStore,
} from "./agent-activity-store"

const WS = "ws_1"

function session(overrides: Partial<ActiveAgentSession>): ActiveAgentSession {
  return {
    sessionId: "sess_1",
    streamId: "stream_a",
    rootStreamId: "stream_a",
    parentAnchorId: null,
    personaName: "Ada",
    startedAt: "2026-06-10T10:00:00.000Z",
    ...overrides,
  }
}

describe("agent-activity-store", () => {
  beforeEach(() => resetAgentActivityStore())

  it("re-seed replaces the set, dropping entries whose end was missed (reconnect)", () => {
    seedAgentActivity(WS, [session({ sessionId: "s1", streamId: "stream_a" })])
    // Reconnect bootstrap no longer lists s1 → it must clear.
    seedAgentActivity(WS, [session({ sessionId: "s2", streamId: "stream_c" })])
    expect(getAgentActivityForStream(WS, "stream_a")).toEqual([])
    expect(getAgentActivityForStream(WS, "stream_c").map((s) => s.sessionId)).toEqual(["s2"])
  })

  it("keeps thread activity separate from its parent stream", () => {
    seedAgentActivity(WS, [
      session({ sessionId: "thread_session", streamId: "stream_thread", rootStreamId: "stream_parent" }),
    ])
    expect(getAgentActivityForStream(WS, "stream_parent")).toEqual([])
    expect(getAgentActivityForStream(WS, "stream_thread").map((s) => s.sessionId)).toEqual(["thread_session"])
  })

  it("removes by session id regardless of root (terminal signal)", () => {
    seedAgentActivity(WS, [session({ sessionId: "s1", rootStreamId: "stream_a" })])
    removeAgentSession(WS, "s1")
    expect(getAgentActivityForStream(WS, "stream_a")).toEqual([])
  })

  it("allows a retry to resume after its non-terminal activity ends", () => {
    upsertAgentSession(WS, session({ sessionId: "s1" }))
    clearAgentSession(WS, "s1")
    upsertAgentSession(WS, session({ sessionId: "s1", stepCount: 2 }))

    expect(getAgentSession(WS, "s1")).toMatchObject({ sessionId: "s1", stepCount: 2 })
  })

  it("does not resurrect a terminal session from a stale started event or seed", () => {
    upsertAgentSession(WS, session({ sessionId: "s1" }))
    removeAgentSession(WS, "s1")

    reconcileAgentActivityFromStreamEvents(
      WS,
      { streamId: "stream_a", rootStreamId: "stream_a", parentAnchorId: null },
      [
        {
          id: "evt_started",
          streamId: "stream_a",
          sequence: "1",
          eventType: "agent_session:started",
          payload: {
            sessionId: "s1",
            personaId: "persona_1",
            personaName: "Ada",
            triggerMessageId: "msg_1",
            startedAt: "2026-06-10T10:00:00.000Z",
          },
          actorId: "persona_1",
          actorType: "persona",
          createdAt: "2026-06-10T10:00:00.000Z",
        },
      ]
    )
    seedAgentActivity(WS, [session({ sessionId: "s1" })])

    expect(getAgentActivityForStream(WS, "stream_a")).toEqual([])
  })

  it("folds a progress tick into a tracked session's live counts", () => {
    upsertAgentSession(WS, session({ sessionId: "s1" }))
    updateAgentSessionProgress(WS, "s1", { stepCount: 3, messageCount: 1 })
    expect(getAgentSession(WS, "s1")).toEqual({
      ...session({ sessionId: "s1" }),
      stepCount: 3,
      messageCount: 1,
      substep: null,
    })
  })

  it("ignores progress for a session it doesn't track (untracked stays absent)", () => {
    updateAgentSessionProgress(WS, "ghost", { stepCount: 9 })
    expect(getAgentSession(WS, "ghost")).toBeUndefined()
  })

  it("a later `started` upsert keeps counts a progress tick already delivered", () => {
    upsertAgentSession(WS, session({ sessionId: "s1" }))
    updateAgentSessionProgress(WS, "s1", { stepCount: 4, messageCount: 2, substep: "Reading docs" })
    upsertAgentSession(WS, session({ sessionId: "s1", personaName: "Ada" }))
    expect(getAgentSession(WS, "s1")).toMatchObject({ stepCount: 4, messageCount: 2, substep: "Reading docs" })
  })

  it("a reconnect re-seed keeps a still-running session's live progress", () => {
    // Reconnect order: the rejoin's bootstrap tick lands first, THEN the workspace
    // bootstrap re-seed. The bootstrap projection carries no progress fields, so a
    // blind replace would blank the row back to "0 steps • 0 messages sent".
    seedAgentActivity(WS, [session({ sessionId: "s1" })])
    updateAgentSessionProgress(WS, "s1", { stepCount: 4, messageCount: 2, substep: "Evaluating results…" })

    seedAgentActivity(WS, [session({ sessionId: "s1" })])

    expect(getAgentSession(WS, "s1")).toMatchObject({
      stepCount: 4,
      messageCount: 2,
      substep: "Evaluating results…",
    })
  })

  describe("anchor keys (what a cold-loaded thinking row reads)", () => {
    it("a bootstrap seed alone puts a thread session under its parent anchor and its trigger", () => {
      const threadSession = session({
        sessionId: "s1",
        streamId: "stream_thread",
        rootStreamId: "stream_parent",
        parentAnchorId: "msg_anchor",
        triggerMessageId: "msg_trigger",
      })
      seedAgentActivity(WS, [threadSession])

      expect({
        anchor: getAgentActivityForAnchor(WS, "msg_anchor"),
        trigger: getAgentActivityForAnchor(WS, "msg_trigger"),
      }).toEqual({ anchor: [threadSession], trigger: [threadSession] })
    })

    it("a terminal signal empties the stream key and both anchor keys", () => {
      seedAgentActivity(WS, [
        session({
          sessionId: "s1",
          streamId: "stream_thread",
          parentAnchorId: "msg_anchor",
          triggerMessageId: "msg_trigger",
        }),
      ])
      removeAgentSession(WS, "s1")

      expect({
        stream: getAgentActivityForStream(WS, "stream_thread"),
        anchor: getAgentActivityForAnchor(WS, "msg_anchor"),
        trigger: getAgentActivityForAnchor(WS, "msg_trigger"),
      }).toEqual({ stream: [], anchor: [], trigger: [] })
    })
  })

  describe("agentActivityStreamContext (which streams report an anchor)", () => {
    it("a thread reports its anchor", () => {
      expect(
        agentActivityStreamContext({
          id: "stream_thread",
          type: "thread",
          rootStreamId: "stream_parent",
          parentAnchorId: "msg_anchor",
        })
      ).toEqual({ streamId: "stream_thread", rootStreamId: "stream_parent", parentAnchorId: "msg_anchor" })
    })

    it("an aside reports none, so its companion never lights the host message", () => {
      // Asides carry `parent_anchor_id` too. Reporting it would paint the host
      // row as working and point its "Reply in thread" at the aside.
      expect(
        agentActivityStreamContext({
          id: "stream_aside",
          type: "aside",
          rootStreamId: null,
          parentAnchorId: "msg_host",
        })
      ).toEqual({ streamId: "stream_aside", rootStreamId: "stream_aside", parentAnchorId: null })
    })
  })
})
