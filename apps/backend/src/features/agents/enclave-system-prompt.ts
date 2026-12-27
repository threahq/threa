import type { Pool } from "pg"
import type { EnclaveMessageTemporal, UserPreferences } from "@threahq/types"
import type { Stream } from "../streams"
import { buildStreamContext } from "./context-builder"
import { buildSystemPrompt, volatileText } from "./companion/prompt/system-prompt"
import { resolvePersonaStyleSlots } from "./companion/config"
import type { Persona } from "./persona-repository"
import type { BuiltInAgentConfig } from "./built-in-agents"

export async function buildEnclaveSystemPrompt(params: {
  pool: Pool
  stream: Stream
  preferences: UserPreferences
  deviceTimezone?: string
  persona: BuiltInAgentConfig
}): Promise<{ stable: string; volatile: string; temporal?: EnclaveMessageTemporal }> {
  const { pool, stream, preferences, deviceTimezone, persona } = params

  const context = await buildStreamContext(pool, stream, { preferences, deviceTimezone, currentTime: new Date() })

  const enclavePersona: Persona = {
    ...persona,
    ownerUserId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }

  const prompt = buildSystemPrompt({
    persona: enclavePersona,
    context,
    scratchpadCustomPrompt: preferences.scratchpadCustomPrompt,
    tools: [],
    styleSlots: resolvePersonaStyleSlots(enclavePersona),
    selfKnowledge: { sealed: true },
  })

  return {
    stable: `${prompt.stable}

## Encrypted scratchpad limits

You are running inside an end-to-end-encrypted scratchpad. You can read this conversation and do web research, but the rest of the workspace never enters this encrypted context: you have no access to workspace memory (GAM), other channels or scratchpads, saved knowledge, or any cross-stream search. This is a deliberate privacy boundary, not an error.

If the user asks you to recall, summarize, or look something up from their workspace or another conversation, do not guess or invent it. Briefly explain that you can't see anything outside this encrypted scratchpad, and offer what you *can* do here (work with what's in this conversation, or research the web).`,
    volatile: volatileText(prompt),
    ...(context.temporal
      ? {
          temporal: {
            timezone: context.temporal.timezone,
            dateFormat: context.temporal.dateFormat,
            timeFormat: context.temporal.timeFormat,
          },
        }
      : {}),
  }
}
