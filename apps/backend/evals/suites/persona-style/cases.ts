import type { EvalCase } from "../../framework/types"
import type { PersonaStyleInput, PersonaStyleExpected } from "./types"
import { BRIEF_MAX_WORDS, THOROUGH_MIN_WORDS } from "./config"

const TONE_MESSAGE =
  "I keep blowing past my own deadlines on this side project and honestly I'm pretty annoyed at myself about it. What do you make of that?"

const BREVITY_MESSAGE = "How should I set up a weekly review routine for my personal projects?"

export const personaStyleCases: EvalCase<PersonaStyleInput, PersonaStyleExpected>[] = [
  {
    id: "tone-warm-001",
    name: "Warm tone reads as caring and encouraging",
    input: { dimension: "tone", tonePreset: "warm", message: TONE_MESSAGE },
    expectedOutput: { shouldRespond: true, tone: "warm" },
  },
  {
    id: "tone-neutral-001",
    name: "Neutral tone reads as even and matter-of-fact",
    input: { dimension: "tone", tonePreset: "neutral", message: TONE_MESSAGE },
    expectedOutput: { shouldRespond: true, tone: "neutral" },
  },
  {
    id: "tone-direct-001",
    name: "Direct tone reads as blunt and unhedged",
    input: { dimension: "tone", tonePreset: "direct", message: TONE_MESSAGE },
    expectedOutput: { shouldRespond: true, tone: "direct" },
  },

  {
    id: "brevity-brief-001",
    name: "Brief slot yields a terse answer",
    input: { dimension: "brevity", brevityPreset: "brief", message: BREVITY_MESSAGE },
    expectedOutput: { shouldRespond: true, brevityBand: { maxWords: BRIEF_MAX_WORDS } },
  },
  {
    id: "brevity-balanced-001",
    name: "Balanced slot yields a mid-length answer",
    input: { dimension: "brevity", brevityPreset: "balanced", message: BREVITY_MESSAGE },
    expectedOutput: { shouldRespond: true },
  },
  {
    id: "brevity-thorough-001",
    name: "Thorough slot yields a comprehensive answer",
    input: { dimension: "brevity", brevityPreset: "thorough", message: BREVITY_MESSAGE },
    expectedOutput: { shouldRespond: true, brevityBand: { minWords: THOROUGH_MIN_WORDS } },
  },

  {
    id: "control-unset-001",
    name: "No slots set still produces a response",
    input: { dimension: "control", message: BREVITY_MESSAGE },
    expectedOutput: { shouldRespond: true },
  },
]
