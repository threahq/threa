import { describe, expect, it } from "vitest"
import { describeAgentContext, type AgentContextInput } from "./agent-context"

const base: AgentContextInput = {
  agent: { id: "persona_shared", model: "openrouter:anthropic/claude-sonnet-5", instructions: null, personal: false },
  e2e: false,
  isAdmin: false,
  deviceSharing: true,
}

function rows(input: Partial<AgentContextInput>) {
  return describeAgentContext({ ...base, ...input }).map(({ id, value, editedBy, link, detail, prose }) => ({
    id,
    value,
    editedBy,
    link,
    ...(detail === undefined ? {} : { detail }),
    ...(prose ? { prose } : {}),
  }))
}

describe("describeAgentContext", () => {
  it("shows a channel's agent model and instructions, brief and device, read-only for non-admins", () => {
    expect(
      rows({
        agent: {
          id: "persona_shared",
          model: "openrouter:anthropic/claude-sonnet-5",
          instructions: "\n**Be kind.**\nCite sources.",
          personal: false,
        },
        brief: { content: "## Goals\nShip the **launch**", loading: false, sharedWith: null },
      })
    ).toEqual([
      { id: "model", value: "Claude Sonnet 5", editedBy: "Edited by workspace admins", link: null },
      {
        id: "agent-instructions",
        value: "4 words",
        editedBy: "Edited by workspace admins",
        link: null,
        detail: "**Be kind.**\nCite sources.",
      },
      {
        id: "brief",
        value: "Goals Ship the launch",
        editedBy: "Edited by members",
        link: { streamSetting: "stream-brief" },
        prose: true,
      },
      {
        id: "device",
        value: "Layout, system and open docs",
        editedBy: "Edited by you",
        link: { setting: "device-sharing" },
      },
    ])
  })

  it("links admins and the owner of a personal agent straight to that agent's editor", () => {
    expect(rows({ isAdmin: true }).slice(0, 2)).toEqual([
      {
        id: "model",
        value: "Claude Sonnet 5",
        editedBy: "Edited by workspace admins",
        link: { persona: "persona_shared" },
      },
      {
        id: "agent-instructions",
        value: "None",
        editedBy: "Edited by workspace admins",
        link: { persona: "persona_shared" },
      },
    ])
    expect(
      rows({
        agent: { id: "persona_mine", model: "openrouter:openai/gpt-5", instructions: "Coach me.", personal: true },
      }).slice(0, 2)
    ).toEqual([
      { id: "model", value: "GPT-5", editedBy: "Edited by you", link: { persona: "persona_mine" } },
      {
        id: "agent-instructions",
        value: "2 words",
        editedBy: "Edited by you",
        link: { persona: "persona_mine" },
        detail: "Coach me.",
      },
    ])
  })

  it("keeps an encrypted scratchpad to Ariadne and your instructions, which is all the enclave gets", () => {
    expect(
      rows({
        e2e: true,
        instructions: "Be brief.",
        brief: { content: "Goals", loading: false, sharedWith: null },
      }).map((row) => [row.id, row.value])
    ).toEqual([
      ["agent", "Ariadne"],
      ["instructions", "Be brief."],
    ])
  })
})
