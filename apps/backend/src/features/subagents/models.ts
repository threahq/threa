import type { UserPreferences, WorkspaceSettings } from "@threahq/types"

export function resolveSubagentModels(params: {
  workspaceSettings: Pick<WorkspaceSettings, "subagentModels">
  userPreferences?: Pick<UserPreferences, "subagentModels"> | null
  isOffered: (model: string) => boolean
}): string[] {
  const { workspaceSettings, userPreferences, isOffered } = params
  const governed = workspaceSettings.subagentModels.filter(isOffered)
  const userSubset = userPreferences?.subagentModels ?? []
  if (userSubset.length === 0) return governed
  return governed.filter((model) => userSubset.includes(model))
}
