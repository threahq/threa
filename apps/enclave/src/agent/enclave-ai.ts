import type { AgentRuntimeAI } from "@threahq/agent-runtime/runtime"
import { providerRequiresCacheBreakpoints } from "@threahq/agent-runtime"
import type { RawChatFn } from "../llm"
import { buildAssistantMessage, toOpenAiMessages, toOpenAiTools } from "./openai-format"

export interface UsageAccumulator {
  promptTokens: number
  completionTokens: number
  cost: number
}

export function addUsage(usage: UsageAccumulator, result: Awaited<ReturnType<RawChatFn>>): void {
  usage.promptTokens += result.usage?.prompt_tokens ?? 0
  usage.completionTokens += result.usage?.completion_tokens ?? 0
  usage.cost += result.usage?.cost ?? 0
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

export function createEnclaveAI(rawChat: RawChatFn, usage: UsageAccumulator): AgentRuntimeAI {
  return {
    async generateTextWithTools(options) {
      const modelId = options.modelString
      const cacheBreakpoint = providerRequiresCacheBreakpoints(modelId.split("/")[0] ?? "")

      const result = await rawChat({
        model: modelId,
        messages: toOpenAiMessages(options.system, options.messages, {
          volatileSystem: options.volatileSystem,
          cacheBreakpoint,
        }),
        tools: toOpenAiTools(options.tools),
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        signal: options.abortSignal,
      })

      addUsage(usage, result)

      const toolCalls = (result.message.tool_calls ?? []).map((tc) => ({
        toolCallId: tc.id,
        toolName: tc.function.name,
        input: parseArguments(tc.function.arguments),
      }))
      const text = result.message.content ?? ""

      return { text, toolCalls, response: { messages: [buildAssistantMessage(text, toolCalls)] } }
    },
  }
}
