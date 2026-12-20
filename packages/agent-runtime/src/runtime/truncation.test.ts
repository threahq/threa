import { describe, expect, it } from "bun:test"
import type { ModelMessage } from "ai"
import { messageChars, TRUNCATED_HISTORY_NOTE, truncateMessages } from "./truncation"

describe("messageChars", () => {
  it("should count an assistant's tool-call input alongside its text when measuring a message", () => {
    const input = { content: "The deploy is out." }
    expect(
      messageChars({
        role: "assistant",
        content: [
          { type: "text", text: "Sending." },
          { type: "tool-call", toolCallId: "call_1", toolName: "send_message", input },
        ],
      })
    ).toBe("Sending.".length + JSON.stringify(input).length)
  })
})

describe("truncateMessages", () => {
  const toolStep = (id: string, inputChars: number, resultChars: number): ModelMessage[] => [
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: id, toolName: "read_url", input: { url: "x".repeat(inputChars) } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName: "read_url",
          output: { type: "text", value: "x".repeat(resultChars) },
        },
      ],
    },
  ]

  it("should drop a tool result whose call was cut and open on a user turn when the cut lands mid-step", () => {
    const messages: ModelMessage[] = [
      { role: "user", content: "question" },
      ...toolStep("c1", 0, 40_000),
      ...toolStep("c2", 30_000, 1_000),
      ...toolStep("c3", 0, 40_000),
    ]

    expect(truncateMessages(messages, 60_000)).toEqual([
      { role: "user", content: TRUNCATED_HISTORY_NOTE },
      ...messages.slice(5),
    ])
  })

  it("should keep the tool work before a trailing runtime prompt when the request itself is cut", () => {
    const finalPrompt: ModelMessage = { role: "user", content: "[This is your final step. Answer now.]" }
    const messages: ModelMessage[] = [
      { role: "user", content: "question" },
      ...toolStep("c1", 0, 40_000),
      ...toolStep("c2", 0, 40_000),
      finalPrompt,
    ]

    expect(truncateMessages(messages, 60_000)).toEqual([
      { role: "user", content: TRUNCATED_HISTORY_NOTE },
      ...messages.slice(3),
    ])
  })
})
