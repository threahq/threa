import { describe, expect, it, mock } from "bun:test"
import { AgentStepTypes, type TraceSource } from "@threahq/types"
import { createSessionTraceProjector } from "./session-trace-sink"
import type { ActiveStep, SessionTrace } from "../trace-emitter"

/**
 * Lightweight stub for SessionTrace. Tracks calls to startStep, emitSubstep,
 * and the per-step complete/updateSubsteps methods so tests can assert on the
 * shared TraceProjector's tool:start → tool:progress → tool:complete flow as
 * it lands through the plaintext sink.
 */
function createTraceStub() {
  const emitSubstep = mock((_params: { stepType: string; substep: string }) => {})
  const activeStepRegistry: Array<{
    stepId: string
    complete: ReturnType<typeof mock>
    updateSubsteps: ReturnType<typeof mock>
  }> = []

  let nextStepId = 0
  const startStep = mock(async (_params: { stepType: string; content?: string }) => {
    const stepId = `step_${++nextStepId}`
    const complete = mock(async (_args?: unknown) => {})
    const updateSubsteps = mock(async (_substeps: Array<{ text: string; at: string }>) => {})
    const activeStep = { complete, updateSubsteps } as unknown as ActiveStep
    activeStepRegistry.push({ stepId, complete, updateSubsteps })
    return activeStep
  })

  return {
    trace: {
      emitSubstep,
      startStep,
    } as unknown as SessionTrace,
    emitSubstep,
    startStep,
    activeStepRegistry,
  }
}

describe("session trace projector tool:progress handling", () => {
  it("forwards tool:progress events to trace.emitSubstep when step exists", async () => {
    const { trace, emitSubstep } = createTraceStub()
    const projector = createSessionTraceProjector(trace)

    // Must create the step first via tool:start
    await projector.handle({
      type: "tool:start",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      input: {},
    })

    await projector.handle({
      type: "tool:progress",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      substep: "Planning queries…",
    })

    expect(emitSubstep).toHaveBeenCalledTimes(1)
    expect(emitSubstep).toHaveBeenCalledWith({
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      substep: "Planning queries…",
    })
  })
})

describe("session trace projector tool:start → progress → complete caching", () => {
  it("creates the step row on tool:start and finalises it on tool:complete", async () => {
    const { trace, startStep, activeStepRegistry } = createTraceStub()
    const projector = createSessionTraceProjector(trace)

    await projector.handle({
      type: "tool:start",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      input: { query: "what did we decide" },
    })

    expect(startStep).toHaveBeenCalledTimes(1)
    expect(startStep).toHaveBeenCalledWith({ stepType: AgentStepTypes.WORKSPACE_SEARCH })

    // tool:complete should finalise the cached step (not create a second one)
    await projector.handle({
      type: "tool:complete",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      input: {},
      output: JSON.stringify({ substeps: [{ text: "Planning…", at: "2026-04-10T12:00:00Z" }] }),
      durationMs: 1500,
      trace: {
        stepType: AgentStepTypes.WORKSPACE_SEARCH,
        content: JSON.stringify({ memoCount: 2, substeps: [{ text: "Planning…", at: "2026-04-10T12:00:00Z" }] }),
      },
    })

    // Still only one startStep call — the cached one was finalised
    expect(startStep).toHaveBeenCalledTimes(1)
    expect(activeStepRegistry).toHaveLength(1)
    expect(activeStepRegistry[0]!.complete).toHaveBeenCalledTimes(1)
  })

  it("finalises the cached step with error content on tool:error", async () => {
    const { trace, startStep, activeStepRegistry } = createTraceStub()
    const projector = createSessionTraceProjector(trace)

    await projector.handle({
      type: "tool:start",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      input: {},
    })

    await projector.handle({
      type: "tool:error",
      toolCallId: "tc_1",
      toolName: "workspace_research",
      error: "boom",
      durationMs: 50,
    })

    // Cached step was finalised — no second startStep
    expect(startStep).toHaveBeenCalledTimes(1)
    expect(activeStepRegistry[0]!.complete).toHaveBeenCalledTimes(1)
    const args = activeStepRegistry[0]!.complete.mock.calls[0]?.[0] as { content?: string }
    expect(args.content).toContain("boom")
  })
})

describe("session trace projector hidden tool support", () => {
  it("full lifecycle of a hidden tool creates no user-facing steps", async () => {
    const { trace, startStep, emitSubstep, activeStepRegistry } = createTraceStub()
    const projector = createSessionTraceProjector(trace)

    await projector.handle({
      type: "tool:start",
      toolCallId: "tc_1",
      toolName: "search_messages",
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      input: { query: "test" },
      hidden: true,
    })

    await projector.handle({
      type: "tool:complete",
      toolCallId: "tc_1",
      toolName: "search_messages",
      input: { query: "test" },
      output: JSON.stringify({ results: [] }),
      durationMs: 200,
      trace: {
        stepType: AgentStepTypes.WORKSPACE_SEARCH,
        content: JSON.stringify({ tool: "search_messages", query: "test" }),
      },
    })

    expect(startStep).not.toHaveBeenCalled()
    expect(emitSubstep).not.toHaveBeenCalled()
    expect(activeStepRegistry).toHaveLength(0)
  })
})

describe("session trace sink atomic steps", () => {
  it("records message:sent with messageId and sources on the completion", async () => {
    const { trace, startStep, activeStepRegistry } = createTraceStub()
    const projector = createSessionTraceProjector(trace)

    const sources: TraceSource[] = [{ type: "web", title: "Atlas", url: "https://tides.example" }]
    await projector.handle({ type: "message:sent", messageId: "msg_reply", content: "Paris.", sources })

    expect(startStep).toHaveBeenCalledWith({ stepType: AgentStepTypes.MESSAGE_SENT, content: "Paris." })
    const args = activeStepRegistry[0]!.complete.mock.calls[0]?.[0] as Record<string, unknown>
    expect(args).toMatchObject({ content: "Paris.", messageId: "msg_reply", sources })
  })
})
