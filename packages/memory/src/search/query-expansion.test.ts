import { describe, expect, it, mock, spyOn } from "bun:test"
import { SearchQueryExpander } from "./query-expansion"
import { StubQueryExpander } from "./query-expansion.stub"
import { logger } from "@threahq/backend-common"
import { AISpendDeniedError } from "@threahq/agent-runtime"

describe("SearchQueryExpander", () => {
  it("returns cleaned variants: trimmed, deduped, original query dropped", async () => {
    const generateObject = mock(async () => ({
      value: {
        variants: ["  Deploy pipeline broke  ", "Deploy pipeline broke", "railway build failed", "query text", ""],
      },
    }))
    const expander = new SearchQueryExpander({ ai: { generateObject } as never })

    const variants = await expander.expand("query text", { workspaceId: "ws_1" })

    expect(variants).toEqual(["Deploy pipeline broke", "railway build failed"])
    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "openrouter:openai/gpt-6-luna",
        telemetry: expect.objectContaining({ functionId: "search-expand" }),
      })
    )
  })

  it("returns [] and logs a warning when the model call throws", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => logger)
    try {
      const expander = new SearchQueryExpander({
        ai: {
          generateObject: async () => {
            throw new Error("boom")
          },
        } as never,
      })

      const variants = await expander.expand("some query", { workspaceId: "ws_1" })

      expect(variants).toEqual([])
      expect(warn).toHaveBeenCalledWith(
        { error: expect.any(Error), workspaceId: "ws_1" },
        "Search query expansion failed; using original query only"
      )
    } finally {
      warn.mockRestore()
    }
  })

  it("should return [] and log the spend denial when the spend gate refuses the call", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => logger)
    try {
      const expander = new SearchQueryExpander({
        ai: {
          generateObject: async () => {
            throw new AISpendDeniedError(
              { workspaceId: "ws_1", userId: "user_1", functionId: "search-expand" },
              "operator_disabled"
            )
          },
        } as never,
      })

      const variants = await expander.expand("some query", { workspaceId: "ws_1" })

      expect(variants).toEqual([])
      expect(warn).toHaveBeenCalledWith(
        { workspaceId: "ws_1", userId: "user_1", functionId: "search-expand", reason: "operator_disabled" },
        "Search query expansion denied by AI spend limit; using original query only"
      )
    } finally {
      warn.mockRestore()
    }
  })
})

describe("StubQueryExpander", () => {
  it("returns no variants (production fail-open behaviour)", async () => {
    const expander = new StubQueryExpander()
    expect(await expander.expand("q", { workspaceId: "ws_1" })).toEqual([])
  })
})
