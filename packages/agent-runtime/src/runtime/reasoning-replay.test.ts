import { describe, expect, test } from "bun:test"
import type { ModelMessage } from "ai"
import { sanitizeAssistantReplay } from "./reasoning-replay"

const detail = {
  type: "reasoning.text",
  text: "Let me think about the user's request carefully.",
  index: 0,
  signature: "ErkJCok",
  format: "anthropic-claude-v1",
}

describe("sanitizeAssistantReplay", () => {
  test("keeps only the reasoning part's copy when a tool call duplicates it", () => {
    const message = {
      role: "assistant",
      content: [
        { type: "reasoning", text: "thinking", providerOptions: { openrouter: { reasoning_details: [detail] } } },
        {
          type: "tool-call",
          toolCallId: "tc_1",
          toolName: "search",
          input: {},
          providerOptions: { openrouter: { reasoning_details: [detail] } },
        },
      ],
    } as unknown as ModelMessage

    expect(sanitizeAssistantReplay(message)).toEqual({
      role: "assistant",
      content: [
        { type: "reasoning", text: "thinking", providerOptions: { openrouter: { reasoning_details: [detail] } } },
        {
          type: "tool-call",
          toolCallId: "tc_1",
          toolName: "search",
          input: {},
          providerOptions: { openrouter: {} },
        },
      ],
    } as unknown as ModelMessage)
  })

  test("preserves other openrouter keys and other provider namespaces", () => {
    const message = {
      role: "assistant",
      content: [
        { type: "reasoning", text: "thinking", providerOptions: { openrouter: { reasoning_details: [detail] } } },
        {
          type: "tool-call",
          toolCallId: "tc_1",
          toolName: "search",
          input: {},
          providerOptions: {
            openrouter: { reasoning_details: [detail], annotations: [{ type: "url_citation" }] },
            anthropic: { cacheControl: { type: "ephemeral" } },
          },
        },
      ],
    } as unknown as ModelMessage

    expect(sanitizeAssistantReplay(message)).toEqual({
      role: "assistant",
      content: [
        { type: "reasoning", text: "thinking", providerOptions: { openrouter: { reasoning_details: [detail] } } },
        {
          type: "tool-call",
          toolCallId: "tc_1",
          toolName: "search",
          input: {},
          providerOptions: {
            openrouter: { annotations: [{ type: "url_citation" }] },
            anthropic: { cacheControl: { type: "ephemeral" } },
          },
        },
      ],
    } as unknown as ModelMessage)
  })
})
