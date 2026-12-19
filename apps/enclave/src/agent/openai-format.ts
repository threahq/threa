import { z } from "zod"
import type { ModelMessage, Tool, ToolResultPart } from "ai"

export interface OpenAiToolCall {
  id: string
  type: "function"
  function: { name: string; arguments: string }
}

export type OpenAiCacheControl = { type: "ephemeral" }

export type OpenAiContentPart =
  | { type: "text"; text: string; cache_control?: OpenAiCacheControl }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "file"; file: { filename: string; file_data: string } }

export interface OpenAiMessage {
  role: "system" | "user" | "assistant" | "tool"
  content: string | OpenAiContentPart[] | null
  tool_calls?: OpenAiToolCall[]
  tool_call_id?: string
}

export interface OpenAiTool {
  type: "function"
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

function contentToText(content: ModelMessage["content"]): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
}

type UserModelPart =
  | { type: "text"; text: string }
  | { type: "image"; image: string }
  | { type: "file"; data: string; mediaType: string; filename: string }

function toUserContent(content: ModelMessage["content"]): string | OpenAiContentPart[] {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts: OpenAiContentPart[] = []
  let hasMedia = false
  for (const raw of content) {
    const part = raw as UserModelPart
    if (part.type === "text" && typeof part.text === "string") {
      parts.push({ type: "text", text: part.text })
    } else if (part.type === "image" && typeof part.image === "string") {
      parts.push({ type: "image_url", image_url: { url: part.image } })
      hasMedia = true
    } else if (part.type === "file" && typeof part.data === "string" && part.mediaType.startsWith("image")) {
      // A tool's image reaches us from the shared agent runtime as a file part holding a data URL.
      parts.push({ type: "image_url", image_url: { url: part.data } })
      hasMedia = true
    } else if (part.type === "file" && typeof part.data === "string") {
      parts.push({
        type: "file",
        file: { filename: part.filename, file_data: `data:${part.mediaType};base64,${part.data}` },
      })
      hasMedia = true
    }
  }
  if (!hasMedia) return parts.map((p) => (p.type === "text" ? p.text : "")).join("")
  return parts
}

function splitAssistant(content: ModelMessage["content"]): { text: string; toolCalls: OpenAiToolCall[] } {
  if (typeof content === "string") return { text: content, toolCalls: [] }
  if (!Array.isArray(content)) return { text: "", toolCalls: [] }

  let text = ""
  const toolCalls: OpenAiToolCall[] = []
  for (const part of content) {
    if (part.type === "text" && typeof part.text === "string") {
      text += part.text
    } else if (part.type === "tool-call") {
      const tc = part as { toolCallId: string; toolName: string; input: unknown }
      toolCalls.push({
        id: tc.toolCallId,
        type: "function",
        function: { name: tc.toolName, arguments: JSON.stringify(tc.input ?? {}) },
      })
    }
  }
  return { text, toolCalls }
}

function toolResultText(part: ToolResultPart): string {
  const output = part.output as { type?: string; value?: unknown } | undefined
  if (output && output.type === "text" && typeof output.value === "string") return output.value
  return JSON.stringify(output?.value ?? output ?? "")
}

export function toOpenAiMessages(
  system: string | undefined,
  messages: ModelMessage[],
  opts?: {
    volatileSystem?: string
    cacheBreakpoint?: boolean
  }
): OpenAiMessage[] {
  const out: OpenAiMessage[] = []
  if (system) {
    out.push(
      opts?.cacheBreakpoint
        ? { role: "system", content: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] }
        : { role: "system", content: system }
    )
  }
  if (opts?.volatileSystem) out.push({ role: "system", content: opts.volatileSystem })

  for (const m of messages) {
    switch (m.role) {
      case "system":
        out.push({ role: "system", content: contentToText(m.content) })
        break
      case "user":
        out.push({ role: "user", content: toUserContent(m.content) })
        break
      case "assistant": {
        const { text, toolCalls } = splitAssistant(m.content)
        out.push({
          role: "assistant",
          content: text.length > 0 ? text : null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        })
        break
      }
      case "tool": {
        const parts = (Array.isArray(m.content) ? m.content : []) as ToolResultPart[]
        for (const part of parts) {
          out.push({ role: "tool", tool_call_id: part.toolCallId, content: toolResultText(part) })
        }
        break
      }
    }
  }
  return out
}

export function toOpenAiTools(tools: Record<string, Tool<any, any>> | undefined): OpenAiTool[] | undefined {
  if (!tools) return undefined
  const list = Object.entries(tools).map(([name, def]) => ({
    type: "function" as const,
    function: {
      name,
      description: typeof def.description === "string" ? def.description : "",
      parameters: toJsonSchema((def as { inputSchema?: unknown }).inputSchema),
    },
  }))
  return list.length > 0 ? list : undefined
}

function toJsonSchema(schema: unknown): Record<string, unknown> {
  try {
    return z.toJSONSchema(schema as z.ZodType) as Record<string, unknown>
  } catch {
    return { type: "object", properties: {}, additionalProperties: true }
  }
}

type AssistantPart =
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }

export function buildAssistantMessage(
  text: string,
  toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>
): ModelMessage {
  if (toolCalls.length === 0) return { role: "assistant", content: text }
  const parts: AssistantPart[] = []
  if (text.length > 0) parts.push({ type: "text", text })
  for (const tc of toolCalls) {
    parts.push({ type: "tool-call", toolCallId: tc.toolCallId, toolName: tc.toolName, input: tc.input })
  }
  return { role: "assistant", content: parts } as unknown as ModelMessage
}
