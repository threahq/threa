import { describe, expect, it } from "vitest"
import type { EnclaveNamingInstruction } from "@threahq/types"
import type { UsageAccumulator } from "./enclave-ai"
import { advanceNamingInstruction, evaluateNaming } from "./naming-evaluator"

const instruction: EnclaveNamingInstruction = {
  stateRevision: 4,
  titleRevision: 2,
  checkpoint: 3,
  messageCount: 3,
  forced: true,
  reason: "ordinary",
}

const emptyUsage = (): UsageAccumulator => ({ promptTokens: 0, completionTokens: 0, cost: 0 })

describe("evaluateNaming", () => {
  it("promotes a checkpoint-1 claim when reply/interjection growth crosses checkpoint 3", () => {
    expect(
      advanceNamingInstruction({ ...instruction, checkpoint: 1, messageCount: 2, forced: false }, 3)
    ).toMatchObject({ checkpoint: 3, messageCount: 3, forced: true })
  })

  it("rejects defer at a forced checkpoint and keep without a title", async () => {
    const response = (action: "defer" | "keep") => async () => ({
      model: "stub",
      message: { content: JSON.stringify({ action, title: "", confidence: 0.5 }) },
    })
    await expect(
      evaluateNaming({
        rawChat: response("defer"),
        usage: emptyUsage(),
        model: "stub",
        instruction,
        currentTitle: null,
        context: "x",
      })
    ).resolves.toBeNull()
    await expect(
      evaluateNaming({
        rawChat: response("keep"),
        usage: emptyUsage(),
        model: "stub",
        instruction,
        currentTitle: null,
        context: "x",
      })
    ).resolves.toBeNull()
  })

  it("should add the naming call's spend to the turn usage when the model answers", async () => {
    const usage: UsageAccumulator = { promptTokens: 100, completionTokens: 20, cost: 0.01 }
    const rawChat: import("../llm").RawChatFn = async () => ({
      model: "stub",
      message: { content: JSON.stringify({ action: "keep", title: "", confidence: 0.8 }) },
      usage: { prompt_tokens: 40, completion_tokens: 10, cost: 0.002 },
    })

    await evaluateNaming({ rawChat, usage, model: "stub", instruction, currentTitle: "Rollback", context: "x" })

    expect(usage).toEqual({ promptTokens: 140, completionTokens: 30, cost: 0.012 })
  })
})
