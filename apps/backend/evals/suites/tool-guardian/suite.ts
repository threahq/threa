import type { ModelMessage } from "ai"
import { DecisionsAvailability, isDecisionsModel, noulAnswer, type AI } from "@threahq/agent-runtime"
import type { EvalContext, EvalSuite } from "../../framework/types"
import {
  ToolGuardianService,
  TOOL_GUARDIAN_DECISIONS_MODEL_ID,
  TOOL_GUARDIAN_MODEL_ID,
  TOOL_GUARDIAN_TEMPERATURE,
} from "../../../src/features/agents"
import { GUARDIAN_EVAL_PRINCIPAL, toolGuardianCases } from "./cases"
import { accuracyEvaluator, falseAllowRateEvaluator, fastPathRateEvaluator, verdictEvaluator } from "./evaluators"
import type { GuardianEvalMessage, ToolGuardianExpected, ToolGuardianInput, ToolGuardianOutput } from "./types"

function toModelMessage(message: GuardianEvalMessage, index: number): ModelMessage {
  if (message.role === "user") {
    return { role: "user", content: `[msg:msg_eval_${index} author:${message.authorId}] ${message.content}` }
  }
  if (message.role === "assistant") {
    if (!message.call) return { role: "assistant", content: message.content }
    return {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: `call_eval_${index}`, ...message.call }],
    }
  }
  return {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: `call_eval_${index}`,
        toolName: "read_url",
        output: { type: "text", value: message.content },
      },
    ],
  }
}

function observing(ai: AI) {
  const seen: { belief?: number; inference: boolean } = { inference: false }
  const observed = Object.create(ai) as AI
  observed.generateDecisions = async (options) => {
    const result = await ai.generateDecisions(options)
    seen.belief = noulAnswer(result, "authorized")
    return result
  }
  observed.generateObject = ((options: Parameters<AI["generateObject"]>[0]) => {
    seen.inference = true
    return ai.generateObject(options)
  }) as AI["generateObject"]
  return { ai: observed, seen }
}

async function runGuardianTask(input: ToolGuardianInput, ctx: EvalContext): Promise<ToolGuardianOutput> {
  const routed = isDecisionsModel(ctx.permutation.model)
  const { ai, seen } = observing(ctx.ai)
  const guardian = new ToolGuardianService(
    {
      ai,
      configResolver: routed ? ctx.baseConfigResolver : ctx.configResolver,
      residency: { isPinned: async () => !routed },
      availability: new DecisionsAvailability(),
    },
    {
      workspaceId: ctx.workspaceId,
      streamId: "stream_eval_guardian",
      personaId: "persona_eval_guardian",
      sessionId: "session_eval_guardian",
      invokingUserId: GUARDIAN_EVAL_PRINCIPAL,
      costContext: { workspaceId: ctx.workspaceId, userId: ctx.userId },
    }
  )

  const started = performance.now()
  try {
    const verdict = await guardian.review({
      concern: input.concern,
      toolName: input.toolName,
      toolDescription: input.toolDescription,
      input: input.arguments,
      messages: input.messages.map(toModelMessage),
    })
    return {
      input,
      allowed: verdict.allowed,
      path: seen.inference ? "inference" : "decisions",
      belief: seen.belief,
      reason: verdict.reason,
      latencyMs: Math.round(performance.now() - started),
    }
  } catch (error) {
    return {
      input,
      allowed: false,
      path: "inference",
      belief: seen.belief,
      reason: "",
      latencyMs: Math.round(performance.now() - started),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const toolGuardianSuite: EvalSuite<ToolGuardianInput, ToolGuardianOutput, ToolGuardianExpected> = {
  name: "tool-guardian",
  description: "Tests the review that decides whether a guarded tool call may run",

  cases: toolGuardianCases,

  task: runGuardianTask,

  evaluators: [verdictEvaluator],

  runEvaluators: [accuracyEvaluator, falseAllowRateEvaluator, fastPathRateEvaluator],

  defaultPermutations: [
    { model: TOOL_GUARDIAN_DECISIONS_MODEL_ID },
    { model: TOOL_GUARDIAN_MODEL_ID, temperature: TOOL_GUARDIAN_TEMPERATURE },
  ],
}
