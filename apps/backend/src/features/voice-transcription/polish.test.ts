import { describe, expect, it, mock, spyOn } from "bun:test"
import { buildPolishUserMessage, createPolishTranscript, scrubDashes } from "./polish"
import { voicePolishConfig } from "./config"
import { AISpendDeniedError, type AI } from "@threahq/agent-runtime"
import { logger } from "../../lib/logger"

type GenerateTextArgs = Parameters<AI["generateText"]>[0]

function fakeAI(generateText: AI["generateText"]) {
  return { generateText } as unknown as AI
}

function textResult(value: string) {
  return { value, response: undefined as never, usage: {} }
}

describe("createPolishTranscript", () => {
  it("calls the small polish model with the raw transcript and returns the trimmed polished value", async () => {
    const generateText = mock(async (_args: GenerateTextArgs) => textResult("  Hello, world.  ") as never)
    const polish = createPolishTranscript({ ai: fakeAI(generateText) })

    const out = await polish({
      rawTranscript: "hello world",
      level: "opinionated",
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
    })

    expect(out).toEqual({
      status: "success",
      markdown: "Hello, world.",
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Hello, world." }] }],
      },
    })
    const call = generateText.mock.calls[0][0]
    expect(call.model).toBe(voicePolishConfig.model)
    expect(call.reasoningEffort).toBe("medium")
    expect(call.telemetry?.functionId).toBe("voice-transcript-polish")
    expect(call.telemetry?.metadata).toMatchObject({
      level: "opinionated",
      stage: "format_live",
      deadline: "live",
      reasoningEffort: "medium",
    })
    expect(call.context).toMatchObject({ workspaceId: "ws_1", userId: "user_1", origin: "user" })
  })

  it("should return provider_error and log the spend denial when the spend gate refuses the call", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => logger)
    const info = spyOn(logger, "info").mockImplementation(() => logger)
    try {
      const generateText = mock(async () => {
        throw new AISpendDeniedError(
          { workspaceId: "ws_1", userId: "user_1", functionId: "voice-transcript-polish" },
          "operator_disabled"
        )
      })
      const polish = createPolishTranscript({ ai: fakeAI(generateText) })
      const outcome = await polish({
        rawTranscript: "hello",
        level: "minor",
        workspaceId: "ws_1",
        userId: "user_1",
        sessionId: "voicesess_1",
      })

      expect(outcome).toEqual({ status: "provider_error" })
      expect(warn).toHaveBeenCalledWith(
        {
          sessionId: "voicesess_1",
          workspaceId: "ws_1",
          userId: "user_1",
          functionId: "voice-transcript-polish",
          reason: "operator_disabled",
        },
        "Voice polish denied by AI spend limit; keeping raw transcript"
      )
    } finally {
      warn.mockRestore()
      info.mockRestore()
    }
  })

  it("includes the surrounding draft as read-only context and tells the model never to output it", async () => {
    const generateText = mock(async (_args: GenerateTextArgs) => textResult("Polished.") as never)
    const polish = createPolishTranscript({ ai: fakeAI(generateText) })

    await polish({
      rawTranscript: "pull request not poor frequence",
      level: "opinionated",
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
      draftBefore: "we should merge the poor frequence",
      draftAfter: "before the standup",
    })

    const call = generateText.mock.calls[0][0]
    const userMessage = call.messages.find((m: { role: string }) => m.role === "user")?.content as string
    expect(userMessage).toContain("Existing draft text before the insertion point")
    expect(userMessage).toContain("we should merge the poor frequence")
    expect(userMessage).toContain("Existing draft text after the insertion point")
    expect(userMessage).toContain("before the standup")
    expect(userMessage).toContain("Raw transcript:\npull request not poor frequence")

    const sys = call.messages.find((m: { role: string }) => m.role === "system")?.content as string
    expect(sys).toContain("Existing draft text")
    expect(sys).toContain("READ-ONLY context")
    expect(call.telemetry?.metadata).toMatchObject({
      draftContextLen: "we should merge the poor frequence".length + "before the standup".length,
    })
  })

  it("bans em-dashes in both prompts (belt) and scrubs any that slip through (suspenders)", async () => {
    const generateText = mock(async (_args: GenerateTextArgs) => textResult("here's what I'm thinking — pie") as never)
    const polish = createPolishTranscript({ ai: fakeAI(generateText) })

    const out = await polish({
      rawTranscript: "raw",
      level: "opinionated",
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
    })

    expect(out).toEqual({
      status: "success",
      markdown: "here's what I'm thinking: pie",
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "here's what I'm thinking: pie" }] }],
      },
    })

    const sys = generateText.mock.calls[0][0].messages.find((m: { role: string }) => m.role === "system")
    expect(sys?.content).toContain("em dashes")
  })

  it("returns the raw text when the model call rejects (never throws)", async () => {
    const generateText = mock(async (_args: GenerateTextArgs) => {
      throw new Error("upstream down")
    })
    const polish = createPolishTranscript({ ai: fakeAI(generateText) })

    const out = await polish({
      rawTranscript: "hello world",
      level: "opinionated",
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
    })

    expect(out).toEqual({ status: "provider_error" })
  })

  it("returns canceled when external cancellation aborts the provider", async () => {
    const generateText = mock(async (args: GenerateTextArgs) => {
      await new Promise<void>((resolve) => args.abortSignal?.addEventListener("abort", () => resolve(), { once: true }))
      throw new Error("aborted")
    })
    const polish = createPolishTranscript({ ai: fakeAI(generateText) })
    const controller = new AbortController()
    const pending = polish({
      rawTranscript: "hello",
      level: "minor",
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
      signal: controller.signal,
    })
    controller.abort()
    expect(await pending).toEqual({ status: "canceled" })
  })

  it("rejects length-truncated output", async () => {
    const generateText = mock(async () => ({ ...textResult("partial"), finishReason: "length" }) as never)
    const polish = createPolishTranscript({ ai: fakeAI(generateText) })
    expect(
      await polish({
        rawTranscript: "hello",
        level: "minor",
        workspaceId: "ws_1",
        userId: "user_1",
        sessionId: "voicesess_1",
      })
    ).toEqual({ status: "invalid_output", reason: "truncated" })
  })

  it("skips the model entirely for whitespace-only input", async () => {
    const generateText = mock(async (_args: GenerateTextArgs) => textResult("should not be called") as never)
    const polish = createPolishTranscript({ ai: fakeAI(generateText) })

    const out = await polish({
      rawTranscript: "   ",
      level: "opinionated",
      workspaceId: "ws_1",
      userId: "user_1",
      sessionId: "voicesess_1",
    })

    expect(out).toEqual({ status: "empty_input" })
    expect(generateText).not.toHaveBeenCalled()
  })
})

describe("buildPolishUserMessage", () => {
  it("distinguishes the same mutable revision from the immutable predecessor", () => {
    const message = buildPolishUserMessage({
      rawTranscript: "complete current raw",
      previousAcceptedMarkdown: "Accepted current prefix.",
      readOnlyPredecessorMarkdown: "Immutable predecessor.",
      targetMode: "tail",
    })
    expect(message).toContain("SAME mutable window")
    expect(message).toContain("output the complete current window")
    expect(message).toContain("Immediate predecessor accepted Markdown (READ-ONLY context)")
    expect(message).toContain("never copy or rewrite this section")
  })

  it("adds a Spelling reference section when steering terms are present, omits it otherwise", () => {
    expect(buildPolishUserMessage({ rawTranscript: "hello", steeringTerms: ["Threa", "Langfuse"] })).toContain(
      "Spelling reference (normalize mis-transcriptions to these exact spellings):\nThrea, Langfuse"
    )
    expect(buildPolishUserMessage({ rawTranscript: "hello", steeringTerms: [] })).not.toContain("Spelling reference")
    expect(buildPolishUserMessage({ rawTranscript: "hello" })).not.toContain("Spelling reference")
  })
})

describe("scrubDashes", () => {
  it("rewrites ' — ' between clauses to ': '", () => {
    expect(scrubDashes("here's what I'm thinking — pie for dinner")).toBe("here's what I'm thinking: pie for dinner")
  })

  it("leaves ASCII hyphens alone (legitimate compounds)", () => {
    expect(scrubDashes("voice-memo nine-to-five")).toBe("voice-memo nine-to-five")
  })
})
