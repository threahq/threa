import { usePreferences } from "@/contexts"
import {
  VOICE_POLISH_MODELS,
  VOICE_TRANSCRIPTION_MODELS,
  type VoicePolishLevel,
  type VoicePolishModelId,
} from "@threahq/types"
import { ChoiceSetting, SettingsSection, type ChoiceOption } from "./setting-primitives"
import { VoiceSteeringWords } from "./voice-steering-words"

const VOICE_DEFAULT_OPTION_ID = "default"

export const MODEL_OPTIONS: ChoiceOption<string>[] = [
  {
    value: VOICE_DEFAULT_OPTION_ID,
    label: "Automatic",
    description: "Threa picks the model. Currently ElevenLabs Scribe v3.",
  },
  ...VOICE_TRANSCRIPTION_MODELS.map((model) => ({
    value: model.id,
    label: model.name,
    description: model.description,
  })),
]

export const POLISH_MODEL_OPTIONS: ChoiceOption<VoicePolishModelId | typeof VOICE_DEFAULT_OPTION_ID>[] = [
  {
    value: VOICE_DEFAULT_OPTION_ID,
    label: "Automatic",
    description: "Threa picks the model. Currently GPT-6 Luna.",
  },
  ...VOICE_POLISH_MODELS.map((model) => ({
    value: model.id,
    label: model.name,
    description: model.description,
  })),
]

export const POLISH_OPTIONS: ChoiceOption<VoicePolishLevel>[] = [
  {
    value: "opinionated",
    label: "Full",
    description: "Removes filler, applies spoken corrections and formats lists. “Show original” undoes it.",
  },
  {
    value: "minor",
    label: "Light",
    description: "Fixes punctuation, capitals and typos. “Show original” undoes it.",
  },
  { value: "none", label: "Off", description: "Text arrives as transcribed." },
]

export function DictationSettings() {
  const { preferences, updatePreference, isLoading } = usePreferences()

  const savedVoiceModel = preferences?.voiceTranscriptionModel ?? null
  const handleVoiceModelChange = (value: string) => {
    const next = value === VOICE_DEFAULT_OPTION_ID ? null : value
    if (next === savedVoiceModel) return
    void updatePreference("voiceTranscriptionModel", next)
  }

  const polishLevel: VoicePolishLevel = preferences?.voicePolishLevel ?? "opinionated"
  const handlePolishLevelChange = (next: VoicePolishLevel) => {
    if (next === polishLevel) return
    void updatePreference("voicePolishLevel", next)
  }

  const savedPolishModel = preferences?.voicePolishModel ?? null
  const handlePolishModelChange = (value: VoicePolishModelId | typeof VOICE_DEFAULT_OPTION_ID) => {
    const next = value === VOICE_DEFAULT_OPTION_ID ? null : value
    if (next === savedPolishModel) return
    void updatePreference("voicePolishModel", next)
  }

  return (
    <SettingsSection section="dictation">
      <ChoiceSetting
        setting="dictation-polish"
        value={polishLevel}
        options={POLISH_OPTIONS}
        onValueChange={handlePolishLevelChange}
        variant="segmented"
        disabled={isLoading}
      />
      <VoiceSteeringWords />
      <ChoiceSetting
        setting="dictation-model"
        value={savedVoiceModel ?? VOICE_DEFAULT_OPTION_ID}
        options={MODEL_OPTIONS}
        onValueChange={handleVoiceModelChange}
        variant="select"
      />
      <ChoiceSetting
        setting="dictation-polish-model"
        value={savedPolishModel ?? VOICE_DEFAULT_OPTION_ID}
        options={POLISH_MODEL_OPTIONS}
        onValueChange={handlePolishModelChange}
        variant="select"
        description={polishLevel === "none" ? "Not used while cleanup is off." : undefined}
      />
    </SettingsSection>
  )
}
