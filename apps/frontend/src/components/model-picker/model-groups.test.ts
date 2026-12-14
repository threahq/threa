import { describe, expect, it } from "vitest"
import { createMockModel } from "@/test/fixtures"
import { availableSuccessor, formatModelPrice, groupModels, modelSubline } from "./model-groups"

const HAIKU = createMockModel("openrouter:anthropic/claude-haiku-5.5", "Claude Haiku 5.5", { recommendedRank: 1 })
const SONNET = createMockModel("openrouter:anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5", { recommendedRank: 2 })
const SOL = createMockModel("openrouter:openai/gpt-6.2-sol", "GPT-6.2 Sol", { lab: "openai" })
const OPUS = createMockModel("openrouter:anthropic/claude-opus-5.5", "Claude Opus 5.5", {
  tier: "premium",
  access: "premium_disabled",
})
const FABLE = createMockModel("openrouter:anthropic/claude-fable-5.2", "Claude Fable 5.2", {
  tier: "locked",
  access: "plan_locked",
})
const OLD_OPUS = createMockModel("openrouter:anthropic/claude-opus-5", "Claude Opus 5", {
  tier: "premium",
  access: "premium_disabled",
  supersededBy: OPUS.id,
})
const OLD_SONNET = createMockModel("openrouter:anthropic/claude-sonnet-5", "Claude Sonnet 5", {
  supersededBy: SONNET.id,
})

describe("groupModels", () => {
  it("orders groups recommended, more, premium, locked, older, with recommended by rank", () => {
    const groups = groupModels([OLD_SONNET, FABLE, SONNET, OPUS, SOL, OLD_OPUS, HAIKU])

    expect(groups.map((group) => [group.label, group.entries.map((entry) => entry.label)])).toEqual([
      ["Recommended", ["Claude Haiku 5.5", "Claude Sonnet 5.5"]],
      ["More models", ["GPT-6.2 Sol"]],
      ["Premium", ["Claude Opus 5.5"]],
      ["Needs a higher plan", ["Claude Fable 5.2"]],
      ["Older models", ["Claude Sonnet 5", "Claude Opus 5"]],
    ])
  })

  it("says an admin can allow premium models only while they are turned off", () => {
    expect(groupModels([OPUS]).at(0)?.note).toBe("An admin can allow these")
    expect(groupModels([{ ...OPUS, access: "available" }]).at(0)?.note).toBeNull()
  })

  it("explains disabled premium models wherever they are listed", () => {
    expect(groupModels([OLD_OPUS, OLD_SONNET]).at(0)?.note).toBe("An admin can allow these")
  })

  it("lists locked models with the rest once the workspace's plan unlocks them", () => {
    expect(groupModels([{ ...FABLE, access: "available" }]).map((group) => group.id)).toEqual(["more"])
  })

  it("leaves empty groups out", () => {
    expect(groupModels([SOL]).map((group) => group.id)).toEqual(["more"])
    expect(groupModels([])).toEqual([])
  })
})

describe("model row text", () => {
  it("points an older model at its successor by name", () => {
    expect(modelSubline(OLD_SONNET, [SONNET, OLD_SONNET])).toBe("Older → use Claude Sonnet 5.5")
  })

  it("offers a successor only when the workspace can use it", () => {
    expect(availableSuccessor(OLD_SONNET, [SONNET, OLD_SONNET])).toBe(SONNET)
    expect(availableSuccessor(OLD_OPUS, [OPUS, OLD_OPUS])).toBeNull()
    expect(availableSuccessor(SONNET, [SONNET])).toBeNull()
  })

  it("prints whole dollars bare and cents with two or three decimals, never rounded", () => {
    expect(formatModelPrice({ inputPerMTok: 0.825, outputPerMTok: 4.125 })).toBe("$0.825 · $4.125")
    expect(formatModelPrice({ inputPerMTok: 2, outputPerMTok: 10 })).toBe("$2 · $10")
    expect(formatModelPrice({ inputPerMTok: 0.1, outputPerMTok: 0.5 })).toBe("$0.10 · $0.50")
    expect(formatModelPrice({ inputPerMTok: 0.003, outputPerMTok: 0.5 })).toBe("$0.003 · $0.50")
    expect(formatModelPrice(null)).toBeNull()
  })
})
