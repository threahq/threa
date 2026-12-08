import { describe, expect, test } from "bun:test"
import type { DecisionOutcome, DecisionRequestInput, DeliveredTurn, StepFrame } from "@threahq/remote-session"
import { HermesApiError, type HermesRunEvent, type HermesRunsClient, type RunStatus } from "./hermes-client"
import {
  HermesTurnRunner,
  frameForEvent,
  idempotencyKeyFor,
  type BridgeSession,
  type ToolPairing,
  type ConversationState,
  type ConversationStore,
} from "./run-bridge"

function makeSession() {
  const calls = {
    steps: [] as Array<{ invocationId: string; frames: StepFrame[] }>,
    replies: [] as Array<{ invocationId: string; text: string }>,
    fails: [] as Array<{ invocationId: string; errorMessage: string }>,
    decisions: [] as DecisionRequestInput[],
    decisionSignals: [] as Array<AbortSignal | undefined>,
  }
  let outcome: DecisionOutcome = {
    status: "cancelled",
    decision: { id: "dec_1" } as DecisionOutcome["decision"],
  }
  const session: BridgeSession = {
    rootStreamId: "stream_root",
    recordSteps: async (invocationId, frames) => {
      calls.steps.push({ invocationId, frames })
      return true
    },
    reply: async (invocationId, text) => {
      calls.replies.push({ invocationId, text })
      return { ok: true, message: "" }
    },
    failTurn: async (invocationId, errorMessage) => {
      calls.fails.push({ invocationId, errorMessage })
      return true
    },
    requestDecision: async (input, opts) => {
      calls.decisions.push(input)
      calls.decisionSignals.push(opts?.signal)
      return outcome
    },
  }
  return {
    session,
    calls,
    setOutcome: (next: DecisionOutcome) => {
      outcome = next
    },
  }
}

function resolvedWith(optionId: string, note: string | null = null): DecisionOutcome {
  return { status: "resolved", optionId, note, decision: { id: "dec_1" } as DecisionOutcome["decision"] }
}

function makeClient(
  script: HermesRunEvent[][],
  statuses: RunStatus[] = [],
  admission: { status?: string; replayed?: boolean } = {}
) {
  const created: Array<Record<string, unknown>> = []
  const steers: Array<{ runId: string; input: string }> = []
  const stops: string[] = []
  const approvals: Array<{ runId: string; choice: string; requestId?: string }> = []
  const steerErrors: Error[] = []
  const forks: Array<{ sourceId: string; forkId: string }> = []
  const forkErrors: Error[] = []
  let getRunCalls = 0
  let subscribe = 0
  const client = {
    forkSession: async (sourceId: string, forkId: string) => {
      const failure = forkErrors.shift()
      if (failure) throw failure
      forks.push({ sourceId, forkId })
    },
    steerRun: async (runId: string, input: string) => {
      const failure = steerErrors.shift()
      if (failure) throw failure
      steers.push({ runId, input })
      return { runId, accepted: true }
    },
    stopRun: async (runId: string) => {
      stops.push(runId)
      return { runId, status: "stopping" }
    },
    respondApproval: async (runId: string, answer: { choice: string; requestId?: string }) => {
      approvals.push({ runId, ...answer })
      return { runId, choice: answer.choice, resolved: true }
    },
    createRun: async (input: Record<string, unknown>) => {
      created.push(input)
      return { runId: "run_1", status: admission.status ?? "queued", replayed: admission.replayed ?? false }
    },
    getRun: async (): Promise<RunStatus> => {
      const status = statuses[Math.min(getRunCalls, statuses.length - 1)]
      getRunCalls += 1
      return status ?? { runId: "run_1", status: "completed", output: "recovered" }
    },
    streamEvents: async function* (): AsyncIterable<HermesRunEvent> {
      const events = script[subscribe] ?? []
      subscribe += 1
      for (const event of events) yield event
    },
  }
  return {
    client: client as unknown as HermesRunsClient,
    created,
    steers,
    stops,
    approvals,
    forks,
    failNextFork: (error: Error) => forkErrors.push(error),
    failNextSteer: (error: Error) => steerErrors.push(error),
    counts: () => ({ getRunCalls, subscribe }),
  }
}

const TURN: DeliveredTurn = {
  invocationId: "binv_1",
  streamId: "stream_thread",
  rootStreamId: "stream_root",
  sourceMessageId: "msg_1",
  content: "Do the thing",
  messageText: "Do the thing",
  attachments: [],
  sealed: false,
}

function makeRunner(client: HermesRunsClient, session: BridgeSession): HermesTurnRunner {
  return new HermesTurnRunner({
    client,
    session,
    sessionKeyFor: (rootStreamId) => `threa:ws_1:${rootStreamId}`,
    sleep: async () => {},
  })
}

/** A tool frame with its trace content reduced to the headline. */
function readable(frame: StepFrame): Record<string, unknown> {
  if (frame.stepType === "thinking") return { ...frame }
  const { content, ...rest } = frame
  const parsed = JSON.parse(content) as { format: string; headline: string; sections: unknown[] }
  expect({ format: parsed.format, sections: parsed.sections }).toEqual({ format: "pi_tool_trace", sections: [] })
  return { ...rest, headline: parsed.headline }
}

/** deliverTurn resolves at admission; let the background consumer settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
}

describe("HermesTurnRunner", () => {
  test("admits the run with the turn content, stream session id and scratchpad session key", async () => {
    const { session } = makeSession()
    const { client, created } = makeClient([[{ event: "run.completed", run_id: "run_1", output: "ok" }]])
    await makeRunner(client, session).deliverTurn(TURN)
    await settle()

    expect(created).toEqual([
      {
        input: "Do the thing",
        sessionId: "stream_thread",
        idempotencyKey: idempotencyKeyFor(TURN.invocationId, TURN.content),
        sessionKey: "threa:ws_1:stream_root",
      },
    ])
  })

  test("maps tool events to phased trace frames and replies with the run output", async () => {
    const { session, calls } = makeSession()
    const { client } = makeClient([
      [
        { event: "run.started", run_id: "run_1" },
        { event: "tool.started", run_id: "run_1", tool: "read_file", preview: "a.ts" },
        { event: "tool.completed", run_id: "run_1", tool: "read_file", duration: 1.234, error: false },
        { event: "tool.started", run_id: "run_1", tool: "read_file", preview: "b.ts" },
        { event: "tool.completed", run_id: "run_1", tool: "read_file", duration: 0.5, preview: "b.ts (2 lines)" },
        { event: "subagent.start", run_id: "run_1", delegation_id: "del_1" },
        { event: "subagent.complete", run_id: "run_1", status: "completed", summary: "found it" },
        { event: "message.delta", run_id: "run_1", delta: "ignored" },
        { event: "run.completed", run_id: "run_1", output: "All done." },
      ],
    ])
    await makeRunner(client, session).deliverTurn(TURN)
    await settle()

    const frames = calls.steps.flatMap((call) => call.frames)
    const ids = frames.map((frame) => frame.clientStepId)
    expect(frames.map(readable)).toEqual([
      { stepType: "tool_call", phase: "started", clientStepId: ids[0], headline: "read_file: a.ts" },
      { stepType: "tool_call", clientStepId: ids[0], headline: "read_file: a.ts", durationMs: 1234 },
      { stepType: "tool_call", phase: "started", clientStepId: ids[2], headline: "read_file: b.ts" },
      { stepType: "tool_call", clientStepId: ids[2], headline: "read_file: b.ts (2 lines)", durationMs: 500 },
      { stepType: "thinking", content: "Subagent started: del_1" },
      { stepType: "thinking", content: "Subagent completed: found it" },
    ])
    expect(ids[0]).not.toBe(ids[2])
    expect(ids[0]).toMatch(/^step_/)
    expect(calls.replies).toEqual([{ invocationId: "binv_1", text: "All done." }])
  })

  test("pairs interleaved tool events by tool name", () => {
    const tools: ToolPairing = new Map()
    const frames = [
      frameForEvent({ event: "tool.started", run_id: "run_1", tool: "read_file", preview: "a.ts" }, tools),
      frameForEvent({ event: "tool.started", run_id: "run_1", tool: "terminal", preview: "ls" }, tools),
      frameForEvent({ event: "tool.completed", run_id: "run_1", tool: "read_file", duration: 0.1 }, tools),
      frameForEvent({ event: "tool.completed", run_id: "run_1", tool: "terminal", error: true }, tools),
    ].map((frame) => readable(frame!))
    expect(frames).toEqual([
      { stepType: "tool_call", phase: "started", clientStepId: frames[0]!.clientStepId, headline: "read_file: a.ts" },
      { stepType: "tool_call", phase: "started", clientStepId: frames[1]!.clientStepId, headline: "terminal: ls" },
      { stepType: "tool_call", clientStepId: frames[0]!.clientStepId, headline: "read_file: a.ts", durationMs: 100 },
      { stepType: "tool_error", clientStepId: frames[1]!.clientStepId, headline: "terminal: ls" },
    ])
  })

  test("rewrites MEDIA output lines into attachment directives", async () => {
    const { session, calls } = makeSession()
    const { client } = makeClient([
      [{ event: "run.completed", run_id: "run_1", output: "Here:\nMEDIA: /tmp/shot.png\nand that is it." }],
    ])
    await makeRunner(client, session).deliverTurn(TURN)
    await settle()

    expect(calls.replies).toEqual([
      { invocationId: "binv_1", text: "Here:\nTHREA_ATTACH: /tmp/shot.png\nand that is it." },
    ])
  })

  test("run.failed fails the turn with the run's error text", async () => {
    const { session, calls } = makeSession()
    const { client } = makeClient([[{ event: "run.failed", run_id: "run_1", error: "rate limited by provider" }]])
    await makeRunner(client, session).deliverTurn(TURN)
    await settle()

    expect({ fails: calls.fails, replies: calls.replies }).toEqual({
      fails: [{ invocationId: "binv_1", errorMessage: "rate limited by provider" }],
      replies: [],
    })
  })

  test("run.cancelled closes the turn without posting text", async () => {
    const { session, calls } = makeSession()
    const { client } = makeClient([[{ event: "run.cancelled", run_id: "run_1", interrupted: true }]])
    await makeRunner(client, session).deliverTurn(TURN)
    await settle()

    expect({ replies: calls.replies, fails: calls.fails }).toEqual({
      replies: [{ invocationId: "binv_1", text: "" }],
      fails: [],
    })
  })

  test("a still-running run is polled, never resubscribed, until it settles", async () => {
    const { session, calls } = makeSession()
    const { client, counts } = makeClient(
      [[], []],
      [
        { runId: "run_1", status: "running" },
        { runId: "run_1", status: "waiting_for_approval" },
        { runId: "run_1", status: "failed", error: "tool exploded" },
      ]
    )
    await makeRunner(client, session).deliverTurn(TURN)
    await settle()

    expect({ ...counts(), fails: calls.fails }).toEqual({
      subscribe: 1,
      getRunCalls: 3,
      fails: [{ invocationId: "binv_1", errorMessage: "tool exploded" }],
    })
  })

  test("a lost event stream is a fallback to the status, not a turn failure", async () => {
    const { session, calls } = makeSession()
    const { client } = makeClient([], [{ runId: "run_1", status: "completed", output: "late" }])
    client.streamEvents = async function* () {
      yield { event: "tool.started", run_id: "run_1", tool: "Bash" }
      throw new Error("run_not_found")
    }
    await makeRunner(client, session).deliverTurn(TURN)
    await settle()

    expect({ steps: calls.steps.length, replies: calls.replies, fails: calls.fails }).toEqual({
      steps: 1,
      replies: [{ invocationId: "binv_1", text: "late" }],
      fails: [],
    })
  })

  test("the idempotency key changes with the content so a rebuilt redelivery is not a 409", () => {
    const same = idempotencyKeyFor(TURN.invocationId, TURN.content)
    const other = idempotencyKeyFor(TURN.invocationId, "Do the other thing")
    expect({
      stable: same === idempotencyKeyFor(TURN.invocationId, TURN.content),
      prefix: same.startsWith("binv_1."),
      differs: same !== other,
    }).toEqual({
      stable: true,
      prefix: true,
      differs: true,
    })
  })
})

/** An event stream the test drives frame by frame, so a run can stay open across assertions. */
function makeGatedClient() {
  const created: Array<Record<string, unknown>> = []
  const steers: Array<{ runId: string; input: string }> = []
  const stops: string[] = []
  const approvals: Array<{ runId: string; choice: string; requestId?: string }> = []
  const steerErrors: Error[] = []
  let steerDeclines = 0
  const queue: HermesRunEvent[] = []
  const forks: Array<{ sourceId: string; forkId: string }> = []
  const admissionErrors: Error[] = []
  let closed = false
  let releaseAdmission: (() => void) | undefined
  const client = {
    forkSession: async (sourceId: string, forkId: string) => {
      forks.push({ sourceId, forkId })
    },
    createRun: async (input: Record<string, unknown>) => {
      created.push(input)
      const runId = `run_${created.length}`
      if (releaseAdmission) await new Promise<void>((resolve) => (releaseAdmission = resolve))
      const failure = admissionErrors.shift()
      if (failure) throw failure
      return { runId, status: "running", replayed: false }
    },
    getRun: async (runId: string): Promise<RunStatus> => ({ runId, status: "running" }),
    steerRun: async (runId: string, input: string) => {
      const failure = steerErrors.shift()
      if (failure) throw failure
      if (steerDeclines > 0) {
        steerDeclines -= 1
        return { runId, accepted: false }
      }
      steers.push({ runId, input })
      return { runId, accepted: true }
    },
    stopRun: async (runId: string) => {
      stops.push(runId)
      return { runId, status: "stopping" }
    },
    respondApproval: async (runId: string, answer: { choice: string; requestId?: string }) => {
      approvals.push({ runId, ...answer })
      return { runId, choice: answer.choice, resolved: true }
    },
    streamEvents: async function* (runId: string, signal?: AbortSignal): AsyncIterable<HermesRunEvent> {
      for (;;) {
        if (signal?.aborted) return
        const index = queue.findIndex((event) => event.run_id === runId)
        const next = index === -1 ? undefined : queue.splice(index, 1)[0]
        if (next) {
          yield next
          continue
        }
        if (closed) return
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
    },
  }
  return {
    client: client as unknown as HermesRunsClient,
    created,
    steers,
    stops,
    approvals,
    forks,
    push: (event: HermesRunEvent) => queue.push(event),
    close: () => {
      closed = true
    },
    failNextSteer: (error: Error) => steerErrors.push(error),
    /** The next steer is acknowledged with `accepted: false`. */
    declineNextSteer: () => {
      steerDeclines += 1
    },
    failNextAdmission: (error: Error) => admissionErrors.push(error),
    /** Park the next createRun until `release` is called. */
    holdAdmission: () => {
      releaseAdmission = () => {}
      return () => releaseAdmission?.()
    },
  }
}

function steerRejected(): HermesApiError {
  return new HermesApiError("run is not accepting steer", { status: 409, code: "run_not_accepting_steer" })
}

const APPROVAL_EVENT: HermesRunEvent = {
  event: "approval.request",
  run_id: "run_1",
  request_id: "req_1",
  command: "rm -rf build",
  description: "Clear the build directory",
  choices: ["once", "session", "always", "deny"],
}

describe("HermesTurnRunner control", () => {
  const CHANNEL_TURN: DeliveredTurn = {
    ...TURN,
    invocationId: "binv_2",
    streamId: "stream_channel",
    rootStreamId: "stream_channel",
    content: "Other thing",
  }

  test("interrupt with a stream stops only that stream's run, and the other still replies", async () => {
    const { session, calls } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    await runner.deliverTurn(CHANNEL_TURN)

    expect(runner.interrupt("stream_thread")).toBe(true)
    gate.push({ event: "run.completed", run_id: "run_2", output: "channel done" })
    await settle()
    gate.close()
    runner.shutdown()

    expect({ stops: gate.stops, replies: calls.replies, fails: calls.fails }).toEqual({
      stops: ["run_1"],
      replies: [{ invocationId: "binv_2", text: "channel done" }],
      fails: [],
    })
  })

  test("steer with a stream reaches only that stream's run", async () => {
    const { session } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    await runner.deliverTurn(CHANNEL_TURN)

    const results = {
      thread: await runner.steer("go left", "stream_thread"),
      elsewhere: await runner.steer("go right", "stream_other"),
    }
    gate.close()
    runner.shutdown()

    expect({ results, steers: gate.steers }).toEqual({
      results: { thread: true, elsewhere: false },
      steers: [{ runId: "run_1", input: "go left" }],
    })
  })

  test("a 429 from the gateway rejects the turn with its message", async () => {
    const { session } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    gate.failNextAdmission(new HermesApiError("Too many concurrent runs", { status: 429 }))

    await expect(runner.deliverTurn(TURN)).rejects.toThrow("Too many concurrent runs")
    await settle()
    expect(runner.hasOpenTurns()).toBe(false)
  })

  test("steer folds the text into the running run", async () => {
    const { session } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)

    expect(await runner.steer("go left", "stream_thread")).toBe(true)
    expect(gate.steers).toEqual([{ runId: "run_1", input: "go left" }])
    gate.close()
    runner.shutdown()
  })

  test("a steer Hermes will not take right now is refused and holds nothing for the next turn", async () => {
    const { session } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    gate.failNextSteer(steerRejected())

    const steered = await runner.steer("go left", "stream_thread")
    gate.push({ event: "run.completed", run_id: "run_1", output: "ok" })
    await settle()
    await runner.deliverTurn({ ...TURN, invocationId: "binv_2", content: "Next" })
    gate.close()

    expect({ steered, steers: gate.steers, nextInput: gate.created[1]?.input }).toEqual({
      steered: false,
      steers: [],
      nextInput: "Next",
    })
    runner.shutdown()
  })

  test("interrupt stops the run and closes its consumer without a reply", async () => {
    const { session, calls } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)

    expect(runner.interrupt()).toBe(true)
    gate.push({ event: "run.cancelled", run_id: "run_1", interrupted: true })
    gate.close()
    await settle()

    expect({ stops: gate.stops, open: runner.runs.size, replies: calls.replies, fails: calls.fails }).toEqual({
      stops: ["run_1"],
      open: 0,
      replies: [],
      fails: [],
    })
  })

  test("an interrupt that lands during admission stops the run Hermes returns", async () => {
    const { session, calls } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    const release = gate.holdAdmission()
    const delivered = runner.deliverTurn(TURN)
    await new Promise((resolve) => setTimeout(resolve, 5))

    expect(runner.interrupt()).toBe(true)
    release()
    await delivered
    gate.push({ event: "run.completed", run_id: "run_1", output: "ran anyway" })
    gate.close()
    await settle()

    expect({ stops: gate.stops, open: runner.runs.size, replies: calls.replies, fails: calls.fails }).toEqual({
      stops: ["run_1"],
      open: 0,
      replies: [],
      fails: [],
    })
  })

  test("an approval request becomes a decision card and its answer is posted back", async () => {
    const { session, calls, setOutcome } = makeSession()
    setOutcome(resolvedWith("once"))
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    gate.push(APPROVAL_EVENT)
    await settle()

    expect(calls.decisions).toEqual([
      {
        title: "Hermes wants to run a command",
        body: "```sh\nrm -rf build\n```\n\nClear the build directory",
        options: [
          { id: "once", label: "Allow once", tone: "primary" },
          { id: "session", label: "Allow this session" },
          { id: "always", label: "Always allow" },
          { id: "deny", label: "Deny", tone: "destructive" },
        ],
        allowNote: true,
        streamId: "stream_thread",
        expiresInMs: 300_000,
        externalRef: "req_1",
      },
    ])
    expect(gate.approvals).toEqual([{ runId: "run_1", choice: "once", requestId: "req_1" }])

    gate.push({ event: "run.completed", run_id: "run_1", output: "removed" })
    gate.close()
    await settle()
    expect(calls.steps.flatMap((call) => call.frames)).toEqual([
      { stepType: "tool_call", content: "Waiting for approval: rm -rf build" },
    ])
    expect(calls.replies).toEqual([{ invocationId: "binv_1", text: "removed" }])
  })

  test("a denial with a note is posted as a deny and steered in as the reason", async () => {
    const { session, setOutcome } = makeSession()
    setOutcome(resolvedWith("deny", "use the make target instead"))
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    gate.push(APPROVAL_EVENT)
    await settle()
    gate.close()

    expect({ approvals: gate.approvals, steers: gate.steers }).toEqual({
      approvals: [{ runId: "run_1", choice: "deny", requestId: "req_1" }],
      steers: [{ runId: "run_1", input: "The user denied this and said: use the make target instead" }],
    })
    runner.shutdown()
  })

  test("a denial note Hermes will not steer is held for the next turn", async () => {
    const { session, setOutcome } = makeSession()
    setOutcome(resolvedWith("deny", "no"))
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    gate.failNextSteer(steerRejected())
    gate.push(APPROVAL_EVENT)
    await settle()
    gate.push({ event: "run.completed", run_id: "run_1", output: "ok" })
    await settle()
    await runner.deliverTurn({ ...TURN, invocationId: "binv_2", content: "Next" })
    gate.close()

    expect(gate.created[1]?.input).toBe("Next\n\n[Steer that arrived between turns]\nThe user denied this and said: no")
    runner.shutdown()
  })

  test("steer text a completed run never consumed is folded into the next turn", async () => {
    const { session } = makeSession()
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    gate.push({ event: "run.completed", run_id: "run_1", output: "ok", pending_steer: "tighten the ending" })
    await settle()
    await runner.deliverTurn({ ...TURN, invocationId: "binv_2", content: "Next" })
    gate.close()

    expect(gate.created[1]?.input).toBe("Next\n\n[Steer that arrived between turns]\ntighten the ending")
    runner.shutdown()
  })

  test("an expired decision denies the approval", async () => {
    const { session, setOutcome } = makeSession()
    setOutcome({ status: "expired", decision: { id: "dec_1" } as DecisionOutcome["decision"] })
    const gate = makeGatedClient()
    const runner = makeRunner(gate.client, session)
    await runner.deliverTurn(TURN)
    gate.push(APPROVAL_EVENT)
    await settle()
    gate.close()

    expect(gate.approvals).toEqual([{ runId: "run_1", choice: "deny", requestId: "req_1" }])
    runner.shutdown()
  })

  test("a bumped conversation generation is persisted and used as the next run's session id", async () => {
    const { session } = makeSession()
    const saved: ConversationState[] = []
    const store: ConversationStore = {
      load: () => ({ generations: {}, forked: ["stream_thread.1"], models: {} }),
      save: (state) => {
        saved.push(state)
      },
    }
    const { client, created } = makeClient([[{ event: "run.completed", run_id: "run_1", output: "ok" }]])
    const runner = new HermesTurnRunner({
      client,
      session,
      sessionKeyFor: () => "threa:ws_1:stream_root",
      sleep: async () => {},
      conversationStore: store,
    })

    expect(runner.conversationFor("stream_thread")).toBe("stream_thread")
    expect(runner.bumpConversation("stream_thread")).toBe("stream_thread.1")
    await runner.deliverTurn(TURN)
    await settle()

    expect({ saved, sessionId: created[0]?.sessionId }).toEqual({
      saved: [{ generations: { stream_thread: 1 }, forked: ["stream_thread.1"], models: {} }],
      sessionId: "stream_thread.1",
    })
  })
})

describe("HermesTurnRunner threads", () => {
  function storeOf(state: ConversationState): { store: ConversationStore; saved: ConversationState[] } {
    const saved: ConversationState[] = []
    return {
      saved,
      store: {
        load: () => state,
        save: (next) => {
          saved.push(next)
        },
      },
    }
  }

  function threadRunner(
    client: HermesRunsClient,
    session: BridgeSession,
    store?: ConversationStore,
    onForked?: (sourceId: string, forkId: string) => Promise<void>
  ): HermesTurnRunner {
    return new HermesTurnRunner({
      client,
      session,
      sessionKeyFor: () => "threa:ws_1:stream_root",
      sleep: async () => {},
      ...(store ? { conversationStore: store } : {}),
      ...(onForked ? { onForked } : {}),
    })
  }

  test("the first turn on a thread forks the root conversation, and the run uses the fork", async () => {
    const { session } = makeSession()
    const { client, created, forks } = makeClient([[{ event: "run.completed", run_id: "run_1", output: "ok" }]])
    const { store, saved } = storeOf({ generations: {}, forked: [], models: {} })
    await threadRunner(client, session, store).deliverTurn(TURN)
    await settle()

    expect({ forks, sessionId: created[0]?.sessionId, saved }).toEqual({
      forks: [{ sourceId: "stream_root", forkId: "stream_thread" }],
      sessionId: "stream_thread",
      saved: [{ generations: {}, forked: ["stream_thread"], models: {} }],
    })
  })

  test("a mention in a channel runs its own unforked conversation under the channel's memory scope", async () => {
    const { session } = makeSession()
    const { client, created, forks } = makeClient([[{ event: "run.completed", run_id: "run_1", output: "ok" }]])
    const runner = new HermesTurnRunner({
      client,
      session,
      sessionKeyFor: (rootStreamId) => `threa:ws_1:${rootStreamId}`,
      sleep: async () => {},
    })
    await runner.deliverTurn({ ...TURN, streamId: "stream_channel_thread", rootStreamId: "stream_channel" })
    await settle()

    expect({ forks, sessionId: created[0]?.sessionId, sessionKey: created[0]?.sessionKey }).toEqual({
      forks: [],
      sessionId: "stream_channel_thread",
      sessionKey: "threa:ws_1:stream_channel",
    })
  })

  test("the second turn on the same thread reuses the fork", async () => {
    const { session } = makeSession()
    const { client, forks } = makeClient([
      [{ event: "run.completed", run_id: "run_1", output: "ok" }],
      [{ event: "run.completed", run_id: "run_1", output: "ok" }],
    ])
    const runner = threadRunner(client, session)
    await runner.deliverTurn(TURN)
    await settle()
    await runner.deliverTurn({ ...TURN, invocationId: "binv_2" })
    await settle()

    expect(forks).toEqual([{ sourceId: "stream_root", forkId: "stream_thread" }])
  })

  test("a restart with the fork in the store does not fork again", async () => {
    const { session } = makeSession()
    const { client, created, forks } = makeClient([[{ event: "run.completed", run_id: "run_1", output: "ok" }]])
    const { store, saved } = storeOf({ generations: {}, forked: ["stream_thread"], models: {} })
    await threadRunner(client, session, store).deliverTurn(TURN)
    await settle()

    expect({ forks, saved, sessionId: created[0]?.sessionId }).toEqual({
      forks: [],
      saved: [],
      sessionId: "stream_thread",
    })
  })

  test("any other fork failure rejects the delivery with the fork error and never starts a run", async () => {
    const { session, calls } = makeSession()
    const { client, created } = makeClient([[{ event: "run.completed", run_id: "run_1", output: "ok" }]])
    client.forkSession = async () => {
      throw new HermesApiError("Fork failed", { status: 500, code: "session_fork_failed" })
    }
    const delivery = threadRunner(client, session).deliverTurn(TURN)

    await expect(delivery).rejects.toThrow("Hermes could not fork stream_root: Fork failed")
    expect({ created, fails: calls.fails }).toEqual({ created: [], fails: [] })
  })
})
