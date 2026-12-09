import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { MUTATING_TOOL_NAMES } from "@threahq/types"
import { buildToolSet } from "../companion/tool-set"
import { createExaEngine } from "@threahq/agent-runtime"
import { loadGuideArticles } from "@threahq/user-guide"

const stub: any = new Proxy(() => stub, { get: () => stub, apply: () => stub })

const subagentDelegation = { allowedModels: ["openrouter:openai/gpt-5.6-terra"], delegateToModel: stub }

function definitions(over: { currentTime: string; timezone: string; briefVersion: number }) {
  const tools = buildToolSet({
    enabledTools: null,
    webSearchEngines: [createExaEngine("test-key")],
    guideArticles: loadGuideArticles(),
    currentTime: over.currentTime,
    timezone: over.timezone,
    briefVersion: over.briefVersion,
    runWorkspaceAgent: stub,
    runGeneralResearch: stub,
    workspace: stub,
    reactions: stub,
    followUps: stub,
    brief: stub,
    docs: stub,
    delegation: stub,
    subagentDelegation,
    reportBack: stub,
    saveMemo: stub,
    github: stub,
    linear: stub,
    supportsVision: true,
  })

  return new Map(
    tools.map((t) => [
      t.name,
      JSON.stringify({
        description: t.config.description,
        promptBlock: t.config.promptBlock ?? null,
        schema: z.toJSONSchema(t.config.inputSchema as never, { io: "input" }),
      }),
    ])
  )
}

describe("tool definition cache stability", () => {
  const a = definitions({ currentTime: "2026-07-26T10:00:00.000Z", timezone: "Europe/Stockholm", briefVersion: 3 })
  const b = definitions({ currentTime: "2026-07-26T10:00:31.000Z", timezone: "America/New_York", briefVersion: 4 })

  test("builds a non-empty tool set, so the comparison below cannot pass vacuously", () => {
    expect(a.size).toBeGreaterThan(20)
    expect([...a.keys()]).toEqual([...b.keys()])
  })

  for (const name of [...new Set([...a.keys()])]) {
    test(`\`${name}\` is byte-identical across differing per-request values`, () => {
      expect(a.get(name)).toBe(b.get(name))
    })
  }
})

describe("mutating tools declare their own effects", () => {
  const built = new Map(
    buildToolSet({
      enabledTools: null,
      webSearchEngines: [createExaEngine("test-key")],
      currentTime: "2026-07-26T10:00:00.000Z",
      timezone: "Europe/Stockholm",
      briefVersion: 1,
      runWorkspaceAgent: stub,
      runGeneralResearch: stub,
      workspace: stub,
      reactions: stub,
      followUps: stub,
      brief: stub,
      docs: stub,
      delegation: stub,
      subagentDelegation,
      reportBack: stub,
      saveMemo: stub,
      settings: stub,
      github: stub,
      linear: stub,
      sandbox: stub,
      supportsVision: true,
    }).map((t) => [t.name, t])
  )

  test("every mutating tool this build constructs is present, so the loop can't pass vacuously", () => {
    expect(MUTATING_TOOL_NAMES.filter((name) => built.has(name))).toEqual([...MUTATING_TOOL_NAMES])
  })

  for (const name of MUTATING_TOOL_NAMES) {
    test(`\`${name}\` declares effects rather than falling back to layer 0`, () => {
      expect(typeof built.get(name)?.config.trace.effects).toBe("function")
    })
  }
})
