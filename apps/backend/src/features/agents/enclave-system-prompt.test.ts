import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool } from "pg"
import {
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  StreamTypes,
  type ToolPrivacyPolicy,
  type UserPreferences,
} from "@threahq/types"
import * as contextBuilder from "./context-builder"
import type { StreamContext } from "./context-builder"
import { UserDeviceContextRepository } from "../device-context"
import { buildEnclaveSystemPrompt } from "./enclave-system-prompt"
import type { Stream } from "../streams"
import type { Persona } from "./persona-repository"
import { ARIADNE_AGENT_ID, getBuiltInAgentConfig } from "./built-in-agents"

afterEach(() => mock.restore())

const STREAM = { id: "stream_1", workspaceId: "ws_1", type: StreamTypes.SCRATCHPAD } as Stream
const PERSONA = {
  id: "persona_ariadne",
  name: "Ariadne",
  model: "openrouter:synthetic/model",
  escalationModel: null,
  systemPrompt: "You are Ariadne.",
  tonePrompt: null,
  tonePreset: null,
  brevityPrompt: null,
  brevityPreset: null,
} as Persona
const PREFS = { scratchpadCustomPrompt: null, shareDeviceWithAgents: false } as unknown as UserPreferences

const SCRATCHPAD_CONTEXT = {
  streamType: StreamTypes.SCRATCHPAD,
  streamInfo: { id: "stream_1", name: null, description: null, slug: null },
  conversationHistory: [],
} as unknown as StreamContext

async function build(
  overrides: {
    context?: StreamContext
    preferences?: UserPreferences
    toolPolicy?: ToolPrivacyPolicy
    persona?: Persona
  } = {}
) {
  spyOn(contextBuilder, "buildStreamContext").mockResolvedValue(overrides.context ?? SCRATCHPAD_CONTEXT)
  return buildEnclaveSystemPrompt({
    pool: {} as Pool,
    stream: STREAM,
    invokingUserId: "usr_1",
    preferences: overrides.preferences ?? PREFS,
    persona: overrides.persona ?? PERSONA,
    toolPolicy: overrides.toolPolicy ?? null,
  })
}

function capabilities(prompt: string): string[] {
  return prompt
    .split("What you can do:\n")[1]!
    .split("\n\n")[0]!
    .split("\n")
    .map((line) => line.replace(/^- /, ""))
}

describe("buildEnclaveSystemPrompt", () => {
  it("should name only the enclave's tools when the conversation is encrypted", async () => {
    const { stable, volatile } = await build()
    const prompt = stable + volatile

    expect(capabilities(stable)).toEqual([
      "Search the web and read web pages.",
      "Run deeper research on the web.",
      "Read shared files (documents, PDFs, spreadsheets and images).",
    ])
    for (const absent of [
      "workspace_research",
      "describe_memo",
      "search_messages",
      "memo:memo_",
      "Encrypted scratchpad limits",
    ]) {
      expect(prompt).not.toContain(absent)
    }
    expect(prompt.split("deliberate privacy boundary").length).toBe(2)
  })

  it("should not claim workspace memory when the conversation is encrypted", async () => {
    const ariadne = { ...getBuiltInAgentConfig(ARIADNE_AGENT_ID)!, ownerUserId: null } as unknown as Persona
    const { stable } = await build({ persona: ariadne })

    expect(ariadne.systemPrompt).toContain("General Agentic Memory")
    expect(stable).toStartWith(
      "You are Ariadne, an AI thinking companion in Threa. You help users explore ideas, think through problems, and make decisions.\n\nLet the question decide the length."
    )
    expect(stable).not.toContain("General Agentic Memory")
    expect(stable).not.toContain("previous conversations and knowledge base")
  })

  it("should leave the web tools out when the stream's policy blocks the web", async () => {
    const { stable } = await build({ toolPolicy: ["messaging"] })

    expect(capabilities(stable)).toEqual(["Read shared files (documents, PDFs, spreadsheets and images)."])
  })

  it("should leave out a thread hierarchy the backend can only see sealed", async () => {
    const thread = {
      streamType: StreamTypes.THREAD,
      streamInfo: { id: "stream_thread", name: null, description: null, slug: null },
      conversationHistory: [],
      threadContext: {
        depth: 2,
        path: [
          { streamId: "stream_1", displayName: null, anchorMessage: null },
          {
            streamId: "stream_thread",
            displayName: null,
            anchorMessage: {
              id: "msg_1",
              streamId: "stream_1",
              content: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
              authorName: "Sam",
            },
          },
        ],
      },
    } as unknown as StreamContext

    const { volatile } = await build({ context: thread })

    expect(volatile).toContain("You are in a thread. This is a focused thread branching from a parent conversation.")
    expect(volatile).not.toContain("Untitled")
    expect(volatile).not.toContain("Spawned from")
  })

  it("should describe the user's device when they share it with agents", async () => {
    const find = spyOn(UserDeviceContextRepository, "find").mockResolvedValue({
      layout: "mobile",
      os: "ios",
      installed: true,
      openDocIds: [],
    } as never)

    const { volatile } = await build({ preferences: { ...PREFS, shareDeviceWithAgents: true } })

    expect(find).toHaveBeenCalledWith(expect.anything(), "ws_1", "usr_1")
    expect(volatile).toContain("## Device")
    expect(volatile).toContain("mobile layout on iOS, as an installed app")
  })
})
