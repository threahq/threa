import { describe, expect, it } from "bun:test"
import { AgentStepTypes, type AgentToolEffect, type TraceSource } from "@threahq/types"

import {
  TraceProjector,
  type TraceStepFinalize,
  type TraceStepRecord,
  type TraceStepSink,
  type TraceSubstepEntry,
} from "./trace-projector"

/**
 * Records every sink call so tests assert on the projected step lifecycle —
 * the single state machine all three surfaces (companion, enclave, bot
 * invocations) share.
 */
function createSinkStub() {
  let nextId = 0
  const records: TraceStepRecord[] = []
  const opened: Array<{ id: number; stepType: string }> = []
  const completed: Array<{ id: number; final: TraceStepFinalize }> = []
  const substeps: Array<{
    id: number
    stepType: string
    text: string
    snapshot: TraceSubstepEntry[]
    toolCallId: string
    toolName: string
  }> = []
  const verified: Array<{ id: number; status: string; reason: string }> = []
  const effected: Array<{ id: number; effects: AgentToolEffect[] }> = []
  /** Sink calls in the order they arrived — effects must land before the finalize. */
  const order: string[] = []

  const sink: TraceStepSink<{ id: number }> = {
    async record(step) {
      records.push(step)
    },
    async open(params) {
      const handle = { id: ++nextId }
      opened.push({ id: handle.id, stepType: params.stepType })
      return handle
    },
    async complete(step, final) {
      order.push("complete")
      completed.push({ id: step.id, final })
    },
    async substep(params) {
      substeps.push({
        id: params.step.id,
        stepType: params.stepType,
        text: params.text,
        snapshot: params.snapshot,
        toolCallId: params.toolCallId,
        toolName: params.toolName,
      })
    },
    async verify(params) {
      verified.push({ id: params.step.id, status: params.status, reason: params.reason })
    },
    async effects(params) {
      order.push("effects")
      effected.push({ id: params.step.id, effects: params.effects })
    },
  }

  return { sink, records, opened, completed, substeps, verified, effected, order }
}

const toolStart = (toolCallId: string, hidden?: boolean) =>
  ({
    type: "tool:start",
    toolCallId,
    toolName: "workspace_research",
    stepType: AgentStepTypes.WORKSPACE_SEARCH,
    input: {},
    ...(hidden !== undefined ? { hidden } : {}),
  }) as const

describe("TraceProjector atomic steps", () => {
  it("records message:sent with messageId and sources", async () => {
    const { sink, records } = createSinkStub()
    const projector = new TraceProjector(sink)

    const sources: TraceSource[] = [{ type: "web", title: "Tide Atlas", url: "https://tides.example/atlas" }]
    await projector.handle({ type: "message:sent", messageId: "msg_reply", content: "Paris.", sources })

    expect(records).toEqual([
      { stepType: AgentStepTypes.MESSAGE_SENT, content: "Paris.", messageId: "msg_reply", sources },
    ])
  })
})

describe("TraceProjector tool lifecycle", () => {
  it("opens at tool:start and finalizes the same step at tool:complete", async () => {
    const { sink, opened, completed } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle(toolStart("tc_1"))
    expect(opened).toEqual([{ id: 1, stepType: AgentStepTypes.WORKSPACE_SEARCH }])

    const sources: TraceSource[] = [{ type: "web", title: "Atlas", url: "https://tides.example" }]
    await projector.handle({
      type: "tool:complete",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      input: {},
      output: "{}",
      durationMs: 1500,
      trace: { stepType: AgentStepTypes.WORKSPACE_SEARCH, content: '{"memoCount":2}', sources },
    })

    expect(opened).toHaveLength(1) // no second open — the cached step was finalized
    expect(completed).toEqual([
      {
        id: 1,
        final: {
          stepType: AgentStepTypes.WORKSPACE_SEARCH,
          content: '{"memoCount":2}',
          sources,
          durationMs: 1500,
        },
      },
    ])
  })

  it("delivers substeps with an accumulating snapshot, in order", async () => {
    const { sink, substeps } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle(toolStart("tc_1"))
    for (const text of ["Planning queries…", "Searching memos…"]) {
      await projector.handle({
        type: "tool:progress",
        toolCallId: "tc_1",
        toolName: "workspace_research",
        stepType: AgentStepTypes.WORKSPACE_SEARCH,
        substep: text,
      })
    }

    expect(substeps).toHaveLength(2)
    expect(substeps[0]!).toMatchObject({ id: 1, text: "Planning queries…", toolCallId: "tc_1" })
    expect(substeps[0]!.snapshot.map((s) => s.text)).toEqual(["Planning queries…"])
    expect(substeps[1]!.snapshot.map((s) => s.text)).toEqual(["Planning queries…", "Searching memos…"])
    expect(substeps[1]!.snapshot.every((s) => typeof s.at === "string")).toBe(true)
  })

  it("finalizes the open step with the error on tool:error, framed as TOOL_ERROR", async () => {
    const { sink, completed, records } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle(toolStart("tc_1"))
    await projector.handle({
      type: "tool:error",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      error: "boom",
      durationMs: 50,
    })

    expect(records).toHaveLength(0)
    expect(completed).toEqual([
      {
        id: 1,
        final: { stepType: AgentStepTypes.TOOL_ERROR, content: "workspace_research failed: boom", durationMs: 50 },
      },
    ])
  })

  it("records a synthetic TOOL_ERROR step for unknown-tool errors (no preceding tool:start)", async () => {
    const { sink, records, completed } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle({
      type: "tool:error",
      toolCallId: "tc_unknown",
      toolName: "nonexistent_tool",
      error: "Unknown tool: nonexistent_tool",
      durationMs: 0,
    })

    expect(completed).toHaveLength(0)
    expect(records).toEqual([
      {
        stepType: AgentStepTypes.TOOL_ERROR,
        content: "nonexistent_tool failed: Unknown tool: nonexistent_tool",
        durationMs: 0,
      },
    ])
  })
})

describe("TraceProjector hidden tools", () => {
  it("a hidden tool's full lifecycle projects no user-facing steps", async () => {
    const { sink, records, opened, completed, substeps } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle(toolStart("tc_1", true))
    await projector.handle({
      type: "tool:progress",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      substep: "Searching…",
    })
    await projector.handle({
      type: "tool:complete",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      input: {},
      output: "{}",
      durationMs: 200,
      trace: { stepType: AgentStepTypes.WORKSPACE_SEARCH, content: "{}" },
    })

    expect(records).toHaveLength(0)
    expect(opened).toHaveLength(0)
    expect(completed).toHaveLength(0)
    expect(substeps).toHaveLength(0)
  })

  it("clears the hidden marker on tool:complete so a later same-id error is not swallowed forever", async () => {
    const { sink, records } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle(toolStart("tc_1", true))
    await projector.handle({
      type: "tool:complete",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      input: {},
      output: "{}",
      durationMs: 10,
      trace: { stepType: AgentStepTypes.WORKSPACE_SEARCH, content: "{}" },
    })
    // A fresh tool:error with the same id now records (the marker was cleared).
    await projector.handle({
      type: "tool:error",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      error: "boom",
      durationMs: 5,
    })

    expect(records).toHaveLength(1)
    expect(records[0]!.stepType).toBe(AgentStepTypes.TOOL_ERROR)
  })
})

describe("TraceProjector guardian verdicts", () => {
  const verification = (toolCallId: string, status: "pending" | "approved" | "denied", reason: string) =>
    ({ type: "tool:verification", toolCallId, toolName: "delegate_task", status, reason, durationMs: 0 }) as const

  it("patches the call's own step rather than opening one of its own", async () => {
    const { sink, opened, verified } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle(toolStart("call_1"))
    await projector.handle(verification("call_1", "pending", ""))
    await projector.handle(verification("call_1", "approved", "The user asked for this."))

    expect(opened).toHaveLength(1)
    expect(verified).toEqual([
      { id: 1, status: "pending", reason: "" },
      { id: 1, status: "approved", reason: "The user asked for this." },
    ])
  })
})

describe("TraceProjector tool effects", () => {
  const complete = (overrides: { effects?: AgentToolEffect[]; content?: string }) =>
    ({
      type: "tool:complete",
      toolCallId: "tc_1",
      toolName: "save_memo",
      input: {},
      output: "{}",
      durationMs: 20,
      trace: {
        stepType: AgentStepTypes.WORKSPACE_SEARCH,
        content: overrides.content ?? "{}",
        ...(overrides.effects !== undefined ? { effects: overrides.effects } : {}),
      },
    }) as const

  it("stamps effects on the open step before finalizing it", async () => {
    const { sink, effected, order } = createSinkStub()
    const projector = new TraceProjector(sink)
    const effects: AgentToolEffect[] = [{ kind: "memo", label: "Tide notes", target: "memo_1" }]

    await projector.handle(toolStart("tc_1"))
    await projector.handle(complete({ effects }))

    // Order is load-bearing: the finalize's RETURNING row is what the
    // step:completed frame carries, so effects must be durable before it runs.
    expect(order).toEqual(["effects", "complete"])
    expect(effected).toEqual([{ id: 1, effects }])
  })

  it("should finalize the step and then rethrow when the effects sink throws", async () => {
    const { sink, completed } = createSinkStub()
    const sinkFailure = new Error("effects write failed")
    const projector = new TraceProjector({
      ...sink,
      effects: async () => {
        throw sinkFailure
      },
    })

    await projector.handle(toolStart("tc_1"))
    const thrown = await projector
      .handle(complete({ effects: [{ kind: "memo", label: "Tide notes", target: "memo_1" }] }))
      .catch((error: unknown) => error)

    expect({ thrown, completedIds: completed.map(({ id }) => id) }).toEqual({ thrown: sinkFailure, completedIds: [1] })
  })

  it("stamps nothing for a guardian-denied call, which wrote nothing", async () => {
    const { sink, effected, completed } = createSinkStub()
    const projector = new TraceProjector(sink)

    await projector.handle(toolStart("tc_1"))
    await projector.handle({
      type: "tool:verification",
      toolCallId: "tc_1",
      toolName: "delegate_task",
      status: "denied",
      reason: "Not what you asked for.",
      durationMs: 5,
    })
    // The denial path emits its own tool:complete, effect-free by construction.
    await projector.handle(complete({ content: "Not taken — waiting for your approval." }))

    expect(effected).toHaveLength(0)
    expect(completed).toHaveLength(1)
  })
})
