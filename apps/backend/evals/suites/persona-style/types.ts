import type { TonePreset, BrevityPreset } from "@threahq/types"

export interface PersonaStyleInput {
  dimension: "tone" | "brevity" | "control"
  tonePreset?: TonePreset
  brevityPreset?: BrevityPreset
  message: string
}

export interface PersonaStyleOutput {
  input: PersonaStyleInput
  reply: string
  responded: boolean
  wordCount: number
  charCount: number
  error?: string
}

export interface PersonaStyleExpected {
  shouldRespond: boolean
  tone?: TonePreset
  brevityBand?: { maxWords?: number; minWords?: number }
}
