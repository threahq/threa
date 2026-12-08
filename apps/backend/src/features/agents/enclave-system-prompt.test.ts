import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool } from "pg"
import * as contextBuilder from "./context-builder"
import * as systemPrompt from "./companion/prompt/system-prompt"
import { buildEnclaveSystemPrompt } from "./enclave-system-prompt"
import type { Stream } from "../streams"
import type { BuiltInAgentConfig } from "./built-in-agents"

afterEach(() => mock.restore())

const STREAM = { id: "stream_1", workspaceId: "ws_1", type: "scratchpad" } as Stream
const PERSONA = { id: "ariadne", name: "Ariadne", systemPrompt: "You are Ariadne." } as BuiltInAgentConfig
const PREFS = { scratchpadCustomPrompt: null } as never

describe("buildEnclaveSystemPrompt", () => {
  it("appends the encrypted-scratchpad limits clause after the shared prompt (UX-7)", async () => {
    spyOn(contextBuilder, "buildStreamContext").mockResolvedValue({} as never)
    spyOn(systemPrompt, "buildSystemPrompt").mockReturnValue({ stable: "BASE_PROMPT", volatile: "_BODY" })

    const result = await buildEnclaveSystemPrompt({
      pool: {} as Pool,
      stream: STREAM,
      preferences: PREFS,
      persona: PERSONA,
    })

    // The shared prompt's stable half leads, and the limits clause joins it —
    // the clause holds for the stream's lifetime, so it belongs above the
    // cache breakpoint rather than after the per-turn tail.
    expect(result.stable.startsWith("BASE_PROMPT")).toBe(true)
    expect(result.stable).toContain("## Encrypted scratchpad limits")
    expect(result.stable).toContain("workspace memory (GAM)")
    expect(result.stable).toMatch(/do not guess or invent/i)
    // The per-turn half is passed through untouched and stays out of the
    // cacheable region.
    expect(result.volatile).toBe("_BODY")
    expect(result.stable).not.toContain("_BODY")
  })
})
