import { logger } from "@threahq/agent-runtime/logger"
import type { EnclaveConfig } from "./config"
import type { OpenAiMessage, OpenAiTool } from "./agent/openai-format"

export interface RawChatRequest {
  model: string
  messages: OpenAiMessage[]
  tools?: OpenAiTool[]
  temperature?: number
  maxTokens?: number
  responseFormat?: {
    type: "json_schema"
    json_schema: { name: string; strict: true; schema: Record<string, unknown> }
  }
  signal?: AbortSignal
}

export interface RawChatResult {
  message: {
    content: string | null
    tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>
  }
  model: string
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number }
}

export type RawChatFn = (req: RawChatRequest) => Promise<RawChatResult>

const OPENROUTER_TIMEOUT_MS = 100_000

export class OpenRouterRequestError extends Error {
  constructor(readonly status: number) {
    super(`OpenRouter request failed: ${status}`)
  }
}

function isProviderFailure(err: unknown): boolean {
  if (err instanceof OpenRouterRequestError) return err.status === 429 || err.status >= 500
  return err instanceof Error && err.name === "TimeoutError"
}

export interface ModelFallback {
  rawChat: RawChatFn
  activeModel: () => string
}

export function withModelFallback(rawChat: RawChatFn, models: string[], canSwitch: () => boolean): ModelFallback {
  let active = 0
  return {
    rawChat: async (req) => {
      for (;;) {
        try {
          return await rawChat({ ...req, model: models[active]! })
        } catch (err) {
          if (active + 1 >= models.length || !canSwitch() || !isProviderFailure(err)) throw err
          logger.warn(
            {
              fromModel: models[active],
              toModel: models[active + 1],
              status: err instanceof OpenRouterRequestError ? err.status : "timeout",
            },
            "Enclave model failed; switching to the fallback model"
          )
          active++
        }
      }
    },
    activeModel: () => models[active]!,
  }
}

interface OpenRouterResponse {
  model?: string
  choices?: Array<{
    message?: {
      content?: string | null
      tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>
    }
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number }
}

export function createOpenRouterChat(config: Pick<EnclaveConfig, "openRouterApiKey" | "openRouterBaseUrl">): RawChatFn {
  return async (req) => {
    const res = await fetch(`${config.openRouterBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.openRouterApiKey}`,
        "X-Title": "Threa Enclave",
      },
      body: JSON.stringify({
        model: req.model,
        messages: req.messages,
        ...(req.tools && req.tools.length > 0 ? { tools: req.tools, tool_choice: "auto" } : {}),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
        ...(req.responseFormat ? { response_format: req.responseFormat } : {}),
        usage: { include: true },
        provider: { data_collection: "deny" },
      }),
      signal: req.signal
        ? AbortSignal.any([req.signal, AbortSignal.timeout(OPENROUTER_TIMEOUT_MS)])
        : AbortSignal.timeout(OPENROUTER_TIMEOUT_MS),
    })

    if (!res.ok) {
      throw new OpenRouterRequestError(res.status)
    }

    const data = (await res.json()) as OpenRouterResponse
    const choice = data.choices?.[0]?.message
    if (!choice) {
      throw new Error("OpenRouter returned no message")
    }

    const toolCalls = (choice.tool_calls ?? [])
      .filter((tc) => tc.function?.name)
      .map((tc) => ({
        id: tc.id ?? "",
        type: "function" as const,
        function: { name: tc.function!.name!, arguments: tc.function!.arguments ?? "{}" },
      }))

    return {
      message: { content: choice.content ?? null, ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}) },
      model: data.model ?? req.model,
      usage: {
        prompt_tokens: data.usage?.prompt_tokens,
        completion_tokens: data.usage?.completion_tokens,
        cost: data.usage?.cost,
      },
    }
  }
}
