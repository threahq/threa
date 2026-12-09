import { AGENT_SETTABLE_PREFERENCE_KEYS, type UserPreferences } from "@threahq/types"

export function buildCurrentSettingsSection(preferences: UserPreferences): string {
  const lines = AGENT_SETTABLE_PREFERENCE_KEYS.map((key) => {
    const value = preferences[key]
    return `- ${key}: ${value === null || value === undefined ? "(unset — inherits the workspace default)" : JSON.stringify(value)}`
  })

  return `

## Their Current Settings

These are the settings you can change for this user, as they stand right now. Use them to answer questions about their setup, and to avoid "changing" something to the value it already has. This list is not a patch: a call passes only the keys the user asked to change.

${lines.join("\n")}`
}
