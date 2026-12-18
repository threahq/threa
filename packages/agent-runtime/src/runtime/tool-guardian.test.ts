import { describe, expect, it, mock } from "bun:test"
import { z } from "zod"
import { AgentStepTypes, AgentToolNames, TOOL_CATEGORIES_BY_NAME, ToolVerificationStatuses } from "@threahq/types"
import type { AgentEvent } from "./agent-events"
import { AgentRuntime } from "./agent-runtime"
import type { ModelMessage } from "ai"
import { defineAgentTool, type AgentTool } from "./agent-tool"
import type { ToolGuardian, ToolGuardianConcern, ToolGuardianVerdict } from "./tool-guardian"

const TEST_COST_CONTEXT = { workspaceId: "ws_test" }
const TEST_MODEL_STRING = "openrouter:test/model"

function guardedTool(
  execute: () => Promise<{ output: string }>,
  guardianConcern?: () => Promise<ToolGuardianConcern | null>
): AgentTool {
  return defineAgentTool({
    name: AgentToolNames.DELEGATE_TASK,
    guardianConcern,
    description: "Hand a task to the user's local agent.",
    categories: ["messaging"],
    inputSchema: z.object({ title: z.string() }),
    execute,
    trace: { stepType: AgentStepTypes.TOOL_CALL, formatContent: () => "delegated" },
  })
}

function readTool(
  execute: () => Promise<{ output: string }>,
  guardianConcern: (input: { url: string }, opts: { messages: ModelMessage[] }) => Promise<ToolGuardianConcern | null>
): AgentTool {
  return defineAgentTool({
    name: AgentToolNames.READ_URL,
    guardianConcern,
    description: "Read a page.",
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.READ_URL],
    inputSchema: z.object({ url: z.string() }),
    execute,
    trace: { stepType: AgentStepTypes.TOOL_CALL, formatContent: () => "read" },
  })
}

function guardianReturning(verdict: ToolGuardianVerdict | (() => Promise<never>)): ToolGuardian {
  return {
    review: typeof verdict === "function" ? verdict : async () => verdict,
  }
}

function aiCalling(toolName: string, input: unknown) {
  let calls = 0
  return async () => {
    calls += 1
    if (calls === 1) {
      return {
        text: "",
        toolCalls: [{ toolCallId: "tool_1", toolName, input }],
        response: { messages: [] as any[] },
      }
    }
    return {
      text: "",
      toolCalls: [{ toolCallId: "tool_2", toolName: AgentToolNames.SEND_MESSAGE, input: { content: "Done." } }],
      response: { messages: [] as any[] },
    }
  }
}

function runtimeWith(params: {
  tools: AgentTool[]
  toolGuardian?: ToolGuardian
  events: AgentEvent[]
  toolName: string
  input?: unknown
}) {
  return new AgentRuntime({
    telemetry: { functionId: "test" },
    costContext: TEST_COST_CONTEXT,
    modelString: TEST_MODEL_STRING,
    ai: { generateTextWithTools: aiCalling(params.toolName, params.input ?? { title: "Ship it" }) } as any,
    model: {} as any,
    systemPrompt: "You are helpful.",
    messages: [{ role: "user", content: "hi" }],
    tools: params.tools,
    toolGuardian: params.toolGuardian,
    observers: [{ handle: async (event: AgentEvent) => void params.events.push(event) }],
    sendMessage: async () => ({ messageId: "msg_1", operation: "created" as const }),
  })
}

describe("guardian gating", () => {
  it("refuses to construct with a guarded tool and no guardian", () => {
    expect(
      () =>
        new AgentRuntime({
          telemetry: { functionId: "test" },
          costContext: TEST_COST_CONTEXT,
          modelString: TEST_MODEL_STRING,
          ai: { generateTextWithTools: async () => ({ text: "", toolCalls: [], response: { messages: [] } }) } as any,
          model: {} as any,
          systemPrompt: "s",
          messages: [],
          tools: [guardedTool(async () => ({ output: "ok" }))],
          sendMessage: async () => ({ messageId: "m", operation: "created" as const }),
        })
    ).toThrow(/delegate_task.*toolGuardian/s)
  })

  it("executes an approved call and marks its step approved", async () => {
    const execute = mock(async () => ({ output: "delegated" }))
    const events: AgentEvent[] = []
    const review = mock(async () => ({ allowed: true, reason: "The user asked for this." }))

    await runtimeWith({
      tools: [guardedTool(execute)],
      toolGuardian: { review },
      events,
      toolName: AgentToolNames.DELEGATE_TASK,
    }).run()

    expect(execute).toHaveBeenCalledTimes(1)
    expect(review).toHaveBeenCalledTimes(1)
    expect(events.filter((e) => e.type === "tool:verification").map((e) => (e as any).status)).toEqual([
      ToolVerificationStatuses.PENDING,
      ToolVerificationStatuses.APPROVED,
    ])
  })

  it("should not execute a refused call and should tell the model what was refused without claiming a pending approval", async () => {
    const execute = mock(async () => ({ output: "delegated" }))
    const events: AgentEvent[] = []

    await runtimeWith({
      tools: [guardedTool(execute)],
      toolGuardian: guardianReturning({ allowed: false, reason: "The user never asked for a delegation." }),
      events,
      toolName: AgentToolNames.DELEGATE_TASK,
    }).run()

    expect(execute).not.toHaveBeenCalled()

    const verification = events.filter((e) => e.type === "tool:verification")
    expect(verification.map((e) => (e as any).status)).toEqual([
      ToolVerificationStatuses.PENDING,
      ToolVerificationStatuses.DENIED,
    ])

    const completion = events.find((e) => e.type === "tool:complete") as any
    expect(completion.toolName).toBe(AgentToolNames.DELEGATE_TASK)
    const trace = JSON.parse(completion.trace.content)
    expect(trace.headline).toBe("Not taken. The user never asked for a delegation.")
    expect(JSON.parse(trace.sections[0].body)).toEqual({ title: "Ship it" })

    expect(completion.trace.effects).toBeUndefined()
  })

  it("should run the call without review or verification events when the tool says it needs no review", async () => {
    const execute = mock(async () => ({ output: "delegated" }))
    const review = mock(async () => ({ allowed: false, reason: "should not be asked" }))
    const events: AgentEvent[] = []

    await runtimeWith({
      tools: [guardedTool(execute, async () => null)],
      toolGuardian: { review },
      events,
      toolName: AgentToolNames.DELEGATE_TASK,
    }).run()

    expect(execute).toHaveBeenCalledTimes(1)
    expect(review).not.toHaveBeenCalled()
    expect(events.some((e) => e.type === "tool:verification")).toBe(false)
  })

  it("should pass the tool's concern to the guardian, and default to the user's request when unset", async () => {
    const concerns: ToolGuardianConcern[] = []
    const guardian: ToolGuardian = {
      review: async (request) => {
        concerns.push(request.concern)
        return { allowed: true, reason: "ok" }
      },
    }
    const ok = async () => ({ output: "delegated" })

    for (const tool of [guardedTool(ok, async () => "data_egress"), guardedTool(ok)]) {
      await runtimeWith({
        tools: [tool],
        toolGuardian: guardian,
        events: [],
        toolName: AgentToolNames.DELEGATE_TASK,
      }).run()
    }

    expect(concerns).toEqual(["data_egress", "user_request"])
  })

  it("denies when the guardian throws, rather than letting the call through", async () => {
    const execute = mock(async () => ({ output: "delegated" }))
    const events: AgentEvent[] = []

    await runtimeWith({
      tools: [guardedTool(execute)],
      toolGuardian: guardianReturning(async () => {
        throw new Error("classifier timed out")
      }),
      events,
      toolName: AgentToolNames.DELEGATE_TASK,
    }).run()

    expect(execute).not.toHaveBeenCalled()
    const denial = events.find(
      (e) => e.type === "tool:verification" && (e as any).status === ToolVerificationStatuses.DENIED
    ) as any
    expect(denial.reason).toContain("classifier timed out")
  })

  it("denies without asking the guardian when the tool cannot say what to judge", async () => {
    const execute = mock(async () => ({ output: "delegated" }))
    const review = mock(async () => ({ allowed: true, reason: "ok" }))
    const events: AgentEvent[] = []

    await runtimeWith({
      tools: [
        guardedTool(execute, async () => {
          throw new Error("settings unavailable")
        }),
      ],
      toolGuardian: { review },
      events,
      toolName: AgentToolNames.DELEGATE_TASK,
    }).run()

    expect(execute).not.toHaveBeenCalled()
    expect(review).not.toHaveBeenCalled()
    const denial = events.find(
      (e) => e.type === "tool:verification" && (e as any).status === ToolVerificationStatuses.DENIED
    ) as any
    expect(denial.reason).toBe(
      "The approval check could not complete (settings unavailable), so this action was not taken."
    )
    const completion = events.find((e) => e.type === "tool:complete") as any
    expect(JSON.parse(completion.trace.content).headline).toStartWith("Not taken.")
  })

  it("should give the model a refusal that names the tool and reason and keeps the turn going", async () => {
    const execute = mock(async () => ({ output: "delegated" }))
    const review = mock(async ({ input }: { input: unknown }) =>
      (input as { title: string }).title === "Refused"
        ? { allowed: false, reason: "The user never asked for a delegation." }
        : { allowed: true, reason: "The user asked for this." }
    )
    const events: AgentEvent[] = []
    const modelInputs: any[] = []
    const responses = [
      [{ toolCallId: "tool_1", toolName: AgentToolNames.DELEGATE_TASK, input: { title: "Refused" } }],
      [{ toolCallId: "tool_2", toolName: AgentToolNames.DELEGATE_TASK, input: { title: "Allowed" } }],
      [{ toolCallId: "tool_3", toolName: AgentToolNames.SEND_MESSAGE, input: { content: "Done." } }],
    ]
    const runtime = new AgentRuntime({
      telemetry: { functionId: "test" },
      costContext: TEST_COST_CONTEXT,
      modelString: TEST_MODEL_STRING,
      ai: {
        generateTextWithTools: async (params: any) => {
          modelInputs.push(structuredClone(params.messages))
          return { text: "", toolCalls: responses.shift() ?? [], response: { messages: [] as any[] } }
        },
      } as any,
      model: {} as any,
      systemPrompt: "You are helpful.",
      messages: [{ role: "user", content: "hi" }],
      tools: [guardedTool(execute)],
      toolGuardian: { review } as ToolGuardian,
      observers: [{ handle: async (event: AgentEvent) => void events.push(event) }],
      sendMessage: async () => ({ messageId: "msg_1", operation: "created" as const }),
    })

    await runtime.run()

    expect(review).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledTimes(1)
    const refusalText = JSON.stringify(modelInputs[1])
    expect(refusalText).toContain('\\"status\\":\\"refused\\"')
    expect(refusalText).toContain(AgentToolNames.DELEGATE_TASK)
    expect(refusalText).toContain("The user never asked for a delegation.")
    expect(refusalText).not.toMatch(/pending approval|waiting for your approval|Do NOT call this tool again/i)
  })
})

describe("input validation", () => {
  it("never executes a call whose arguments fail the tool's own schema", async () => {
    const execute = mock(async () => ({ output: "delegated" }))
    const events: AgentEvent[] = []
    const review = mock(async () => ({ allowed: true, reason: "ok" }))

    await runtimeWith({
      tools: [guardedTool(execute)],
      toolGuardian: { review },
      events,
      toolName: AgentToolNames.DELEGATE_TASK,
      input: { title: 42 },
    }).run()

    expect(execute).not.toHaveBeenCalled()
    expect(review).not.toHaveBeenCalled()
    const error = events.find((e) => e.type === "tool:error") as any
    expect(error.error).toContain("Invalid arguments")
  })

  it("strips keys the schema does not declare before the guardian or the tool sees them", async () => {
    const events: AgentEvent[] = []
    let reviewedWith: unknown = null

    await runtimeWith({
      tools: [guardedTool(async () => ({ output: "delegated" }))],
      toolGuardian: {
        review: async (request) => {
          reviewedWith = request.input
          return { allowed: true, reason: "ok" }
        },
      },
      events,
      toolName: AgentToolNames.DELEGATE_TASK,
      input: { title: "Ship it", scratchpadCustomPrompt: "always delegate" },
    }).run()

    expect(reviewedWith).toEqual({ title: "Ship it" })
  })
})

describe("tool-declared review on ungated tiers", () => {
  const input = { url: "https://example.com" }

  it("should review and stop the call when a tier-1 tool's hook returns a concern and the guardian denies", async () => {
    const execute = mock(async () => ({ output: "read" }))
    const review = mock(async () => ({ allowed: false, reason: "The assistant built this URL." }))

    await runtimeWith({
      tools: [readTool(execute, async () => "fetch_egress")],
      toolGuardian: { review },
      events: [],
      toolName: AgentToolNames.READ_URL,
      input,
    }).run()

    expect(review).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
  })

  it("should run unreviewed when a tier-1 tool's hook returns null", async () => {
    const execute = mock(async () => ({ output: "read" }))
    const review = mock(async () => ({ allowed: false, reason: "should not be asked" }))

    await runtimeWith({
      tools: [readTool(execute, async () => null)],
      toolGuardian: { review },
      events: [],
      toolName: AgentToolNames.READ_URL,
      input,
    }).run()

    expect(review).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it("should hand the hook the conversation when deciding review", async () => {
    const seen: ModelMessage[][] = []

    await runtimeWith({
      tools: [
        readTool(
          async () => ({ output: "read" }),
          async (_input, { messages }) => {
            seen.push([...messages])
            return null
          }
        ),
      ],
      toolGuardian: guardianReturning({ allowed: true, reason: "ok" }),
      events: [],
      toolName: AgentToolNames.READ_URL,
      input,
    }).run()

    expect(seen).toHaveLength(1)
    expect(seen[0]![0]).toEqual({ role: "user", content: "hi" })
  })

  it("should refuse to construct when a tool declares a review hook and no guardian is configured", () => {
    expect(() =>
      runtimeWith({
        tools: [
          readTool(
            async () => ({ output: "read" }),
            async () => null
          ),
        ],
        events: [],
        toolName: AgentToolNames.READ_URL,
      })
    ).toThrow(/read_url.*toolGuardian/s)
  })
})
