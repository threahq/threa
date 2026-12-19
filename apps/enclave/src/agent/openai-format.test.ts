import { describe, expect, it } from "vitest"
import type { ModelMessage } from "ai"
import { buildAssistantMessage, toOpenAiMessages } from "./openai-format"

describe("toOpenAiMessages", () => {
  it("emits tool_calls for an assistant message carrying tool-call parts", () => {
    const messages: ModelMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "text", text: "let me check" },
          { type: "tool-call", toolCallId: "c1", toolName: "send_message", input: { content: "ok" } },
        ],
      } as unknown as ModelMessage,
    ]
    expect(toOpenAiMessages(undefined, messages)).toEqual([
      {
        role: "assistant",
        content: "let me check",
        tool_calls: [{ id: "c1", type: "function", function: { name: "send_message", arguments: '{"content":"ok"}' } }],
      },
    ])
  })

  it("fans a tool-role message out to one OpenAI tool message per result, keyed by call id", () => {
    const messages: ModelMessage[] = [
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "c1", toolName: "search", output: { type: "text", value: "result A" } },
          { type: "tool-result", toolCallId: "c2", toolName: "search", output: { type: "text", value: "result B" } },
        ],
      } as unknown as ModelMessage,
    ]
    expect(toOpenAiMessages(undefined, messages)).toEqual([
      { role: "tool", tool_call_id: "c1", content: "result A" },
      { role: "tool", tool_call_id: "c2", content: "result B" },
    ])
  })

  it("sends an image a tool returned as an image_url part", () => {
    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "from the tool" },
          { type: "file", data: "data:image/png;base64,AAAA", mediaType: "image" },
        ],
      },
    ]
    expect(toOpenAiMessages(undefined, messages)).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "from the tool" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        ],
      },
    ])
  })
})

describe("buildAssistantMessage", () => {
  it("rebuilds tool-call parts so the conversation round-trips", () => {
    const msg = buildAssistantMessage("thinking", [
      { toolCallId: "c1", toolName: "send_message", input: { content: "x" } },
    ])
    expect(msg).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "thinking" },
        { type: "tool-call", toolCallId: "c1", toolName: "send_message", input: { content: "x" } },
      ],
    })
  })
})
