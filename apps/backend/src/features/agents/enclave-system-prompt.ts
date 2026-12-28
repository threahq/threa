import type { Pool } from "pg"
import type { EnclaveMessageTemporal, ToolPrivacyPolicy, UserPreferences } from "@threahq/types"
import { enclaveToolNamesForPolicy } from "@threahq/agent-runtime"
import type { Stream } from "../streams"
import { UserDeviceContextRepository } from "../device-context"
import { buildStreamContext } from "./context-builder"
import { buildSystemPrompt, volatileText } from "./companion/prompt/system-prompt"
import { resolveScratchpadCustomPrompt } from "./companion/context"
import { resolvePersonaStyleSlots } from "./companion/config"
import type { Persona } from "./persona-repository"

export async function buildEnclaveSystemPrompt(params: {
  pool: Pool
  stream: Stream
  invokingUserId: string
  preferences: UserPreferences
  deviceTimezone?: string
  persona: Persona
  toolPolicy: ToolPrivacyPolicy
}): Promise<{ stable: string; volatile: string; temporal?: EnclaveMessageTemporal }> {
  const { pool, stream, invokingUserId, preferences, deviceTimezone, persona, toolPolicy } = params

  const [context, scratchpadCustomPrompt, deviceContext] = await Promise.all([
    buildStreamContext(pool, stream, { preferences, deviceTimezone, currentTime: new Date() }),
    resolveScratchpadCustomPrompt(pool, stream, preferences),
    preferences.shareDeviceWithAgents
      ? UserDeviceContextRepository.find(pool, stream.workspaceId, invokingUserId)
      : Promise.resolve(null),
  ])

  const prompt = buildSystemPrompt({
    persona,
    context,
    scratchpadCustomPrompt,
    purpose: { kind: "catch_up" },
    toolNames: enclaveToolNamesForPolicy(toolPolicy),
    styleSlots: resolvePersonaStyleSlots(persona),
    selfKnowledge: { sealed: true },
    deviceContext,
  })

  return {
    stable: prompt.stable,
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
