import { describe, expect, test, mock } from "bun:test"
import { AgentStepTypes } from "@threahq/types"
import type { GeneralResearchResult } from "./general-researcher"
import { createGeneralResearchTool, type RunGeneralResearchOptions } from "./general-research-tool"

function buildResult(overrides: Partial<GeneralResearchResult> = {}): GeneralResearchResult {
  return {
    brief: "Synthesised, cited research brief.",
    sources: [
      { type: "web", title: "Docs", url: "https://example.com/docs", snippet: "…" },
      { type: "workspace", title: "Orphan", url: "" },
    ],
    substeps: [{ text: "Searching the web…", at: "2026-05-29T00:00:00.000Z" }],
    provenanceStreamIds: [],
    ...overrides,
  }
}

describe("general_research tool", () => {
  test("folds the brief into findings and returns a compact status output", async () => {
    const runGeneralResearch = mock(async (_query: string, _opts: RunGeneralResearchOptions) => buildResult())
    const tool = createGeneralResearchTool({ runGeneralResearch, scope: "workspace-web-integrations" })

    const result = await tool.config.execute({ query: "Is the auth PR merged?" }, { toolCallId: "tc_1" })

    expect(tool.config.trace.stepType).toBe(AgentStepTypes.RESEARCH)
    expect(result.findings).toBe("## Research Brief\n\nSynthesised, cited research brief.")
    expect(result.sources).toEqual([{ type: "web", title: "Docs", url: "https://example.com/docs", snippet: "…" }])

    const output = JSON.parse(result.output)
    expect(output).toMatchObject({
      status: "ok",
      partial: false,
      briefAdded: true,
      briefLocation: "the message after this tool result, under the Research Brief heading",
      sourceCount: 1,
    })
    expect(output.substeps[0].text).toBe("Searching the web…")
  })

  test("carries the full brief in the trace content but keeps it out of the LLM output", async () => {
    const runGeneralResearch = mock(async () => buildResult())
    const tool = createGeneralResearchTool({ runGeneralResearch, scope: "workspace-web-integrations" })

    const result = await tool.config.execute({ query: "anything" }, { toolCallId: "tc_1" })

    const traceContent = JSON.parse(tool.config.trace.formatContent({ query: "anything" }, result))
    expect(traceContent.brief).toBe("Synthesised, cited research brief.")
    expect(JSON.parse(result.output).brief).toBeUndefined()
  })

  test("surfaces partial results with their reason", async () => {
    const runGeneralResearch = mock(async () => buildResult({ partial: true, partialReason: "timeout", brief: "" }))
    const tool = createGeneralResearchTool({ runGeneralResearch, scope: "workspace-web-integrations" })

    const result = await tool.config.execute({ query: "anything" }, { toolCallId: "tc_1" })

    const output = JSON.parse(result.output)
    expect(output).toMatchObject({
      status: "partial",
      partial: true,
      partialReason: "timeout",
      briefAdded: false,
      briefLocation: null,
    })
    expect(result.findings).toBeUndefined()
  })
})
