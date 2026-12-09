import { usePreferences } from "@/contexts"
import { SteeringWordsEditor } from "./steering-words-editor"

export function VoiceSteeringWords() {
  const { preferences, updatePreference, isLoading } = usePreferences()
  return (
    <SteeringWordsEditor
      setting="steering-words"
      words={preferences?.voiceSteeringWords ?? []}
      ready={preferences != null}
      busy={isLoading}
      canEdit
      onChange={(next) => void updatePreference("voiceSteeringWords", next)}
    />
  )
}
