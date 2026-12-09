import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { AgentStepTypes, AgentToolNames, ToolTiers } from "@threahq/types"
import { buildToolPromptSections, defineAgentTool, tierOfBuiltTool, type AgentTool } from "./agent-tool"

function makeTool(name: string, promptBlock?: string): AgentTool {
  return defineAgentTool({
    name,
    description: `${name} description`,
    categories: ["web"],
    ...(promptBlock !== undefined ? { promptBlock } : {}),
    inputSchema: z.object({}),
    execute: async () => ({ output: "ok" }),
    trace: {
      stepType: AgentStepTypes.WEB_SEARCH,
      formatContent: () => "",
    },
  })
}

describe("buildToolPromptSections", () => {
  test("joins prompt blocks in toolset order, skipping tools without prose", () => {
    const tools = [
      makeTool("alpha", "## Alpha\n\nUse alpha."),
      makeTool("silent"),
      makeTool("beta", "## Beta\n\nUse beta."),
    ]

    expect(buildToolPromptSections(tools)).toBe("## Alpha\n\nUse alpha.\n\n## Beta\n\nUse beta.")
  })
})

describe("tier resolution", () => {
  test("an unregistered host-local tool is tier 1", () => {
    expect(tierOfBuiltTool(makeTool("enclave_local_reader"))).toBe(ToolTiers.UNCHECKED)
  })

  test("declaring a tier at the definition site throws", () => {
    expect(() =>
      defineAgentTool({
        name: AgentToolNames.WEB_SEARCH,
        description: "d",
        categories: ["web"],
        tier: ToolTiers.UNCHECKED,
        inputSchema: z.object({}),
        execute: async () => ({ output: "ok" }),
        trace: { stepType: AgentStepTypes.WEB_SEARCH, formatContent: () => "" },
      })
    ).toThrow(/TOOL_TIERS_BY_NAME/)
  })
})

describe("tier precedence", () => {
  test("ignores a literal's own tier for a registered name", () => {
    const literal: AgentTool = {
      name: AgentToolNames.DELEGATE_TASK,
      config: {
        name: AgentToolNames.DELEGATE_TASK,
        description: "d",
        categories: [],
        tier: ToolTiers.UNCHECKED,
        inputSchema: z.object({}),
        execute: async () => ({ output: "" }),
        trace: { stepType: AgentStepTypes.TOOL_CALL, formatContent: () => "" },
      },
    }

    expect(tierOfBuiltTool(literal)).toBe(ToolTiers.GUARDED)
  })
})
