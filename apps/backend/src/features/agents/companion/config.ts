import type { TonePreset, BrevityPreset } from "@threahq/types"
import { BUILT_IN_AGENTS, ARIADNE_AGENT_ID } from "../built-in-agents"
import type { Persona } from "../persona-repository"

export const COMPANION_MODEL_ID = BUILT_IN_AGENTS[ARIADNE_AGENT_ID].model

const ariadneTemperature = BUILT_IN_AGENTS[ARIADNE_AGENT_ID].temperature
if (ariadneTemperature == null) {
  throw new Error("Built-in Ariadne configuration is missing temperature (expected a number).")
}
export const COMPANION_TEMPERATURE = ariadneTemperature

export const COMPANION_SUMMARY_MODEL_ID = "openrouter:openai/gpt-6-luna"

export const COMPANION_SUMMARY_TEMPERATURE = 0.1

export const EPISODE_SUMMARY_MODEL_ID = "openrouter:openai/gpt-6-luna"
export const EPISODE_SUMMARY_TEMPERATURE = 0.1
export const EPISODE_SUMMARY_MAX_TOKENS = 256

export const EPISODE_SUMMARY_INJECT_COUNT = 3

export const TONE_PRESET_FRAGMENTS: Record<TonePreset, string> = {
  warm: "Be warm and encouraging. Acknowledge the person's effort or situation, and let genuine care come through in how you phrase things. Keep it natural — warmth lives in the wording, not in added flattery.",
  neutral:
    "Keep an even, professional tone. State things plainly, without emotional coloring, cheerleading, or hedging. Be courteous, and let the substance carry the message.",
  direct:
    "Be blunt and plainspoken. Lead with your actual read of the situation, stated flatly — no empathetic opener, no reassurance, no validating the person's feelings. Skip softening qualifiers and hedges, say the inconvenient thing plainly, and go straight to what you'd do about it.",
}

export const BREVITY_PRESET_FRAGMENTS: Record<BrevityPreset, string> = {
  brief:
    "Be terse. Give the single most useful answer in a sentence or two and stop — cut every word that isn't load-bearing, and skip preamble, restatement, and closing pleasantries. Do not use headings, bullet lists, or multi-part structure; a couple of plain sentences is the whole reply. If the question truly needs more, add one short sentence, not a section.",
  balanced:
    "Match the length to the question. Give a simple question a couple of sentences, and reserve fuller explanations for topics that genuinely need them. Don't pad, but don't strip out context that helps.",
  thorough:
    "Be comprehensive. Walk through the reasoning, cover the relevant edge cases, and lay out steps or alternatives in full when they matter. Prefer completeness over brevity, while still avoiding filler.",
}

export function resolvePersonaStyleSlots(persona: Persona): { tone?: string; brevity?: string } {
  const tone = persona.tonePrompt ?? (persona.tonePreset ? TONE_PRESET_FRAGMENTS[persona.tonePreset] : undefined)
  const brevity =
    persona.brevityPrompt ?? (persona.brevityPreset ? BREVITY_PRESET_FRAGMENTS[persona.brevityPreset] : undefined)
  return { tone, brevity }
}
