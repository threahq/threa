import { DEFAULT_SUBAGENT_MODELS, type ModelCatalogEntry } from "@threahq/types"
import { usePreferences } from "@/contexts"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { useWorkspaceModels } from "@/hooks/use-workspace-models"
import { modelDisplayName } from "@/lib/model-display"
import { ModelName, ModelPriceTag } from "@/components/model-picker/model-row"
import { CircleAlert } from "@/components/icons"
import { SettingNotice, SettingsDisclosure, settingIds } from "./setting-primitives"
import { SettingCheckboxList } from "./setting-lists"
import { SETTING_MUTED_NOTE_TEXT } from "./setting-text"

const LAST_MODEL_NOTE_ID = "personal-subagent-models-last"

interface SubagentModelsState {
  selected: readonly string[]
  hasSubset: boolean
  delegationOff: boolean
  available: boolean
}

export function subagentModelsState(
  workspaceModels: readonly string[],
  stored: readonly string[]
): SubagentModelsState {
  const narrowed = workspaceModels.filter((id) => stored.includes(id))
  const hasSubset = stored.length > 0
  const delegationOff = hasSubset && narrowed.length === 0
  return {
    selected: hasSubset ? narrowed : workspaceModels,
    hasSubset,
    delegationOff,
    available: workspaceModels.length >= 2 || (delegationOff && workspaceModels.length > 0),
  }
}

export function PersonalSubagentModelsSection({ workspaceId }: { workspaceId: string }) {
  const { preferences, updatePreference, isLoading } = usePreferences()
  const bootstrap = useCachedWorkspaceBootstrap(workspaceId)
  const workspaceSettings = bootstrap?.workspaceSettings ?? null
  const workspaceModels = workspaceSettings?.subagentModels ?? DEFAULT_SUBAGENT_MODELS
  const catalog = useWorkspaceModels(workspaceId).data ?? []
  const entryOf = (modelId: string): ModelCatalogEntry | undefined => catalog.find((entry) => entry.id === modelId)
  const labelOf = (modelId: string): string => entryOf(modelId)?.label ?? modelDisplayName(modelId)
  const { selected, hasSubset, delegationOff, available } = subagentModelsState(
    workspaceModels,
    preferences?.subagentModels ?? []
  )
  if (!available) return null

  const toggle = (modelId: string, next: boolean) => {
    const updated = new Set(selected)
    if (next) updated.add(modelId)
    else updated.delete(modelId)
    const ordered = workspaceModels.filter((id) => updated.has(id))
    void updatePreference("subagentModels", ordered.length === workspaceModels.length ? [] : ordered)
  }

  const ids = settingIds("subagent-models")
  let summary = "None picked"
  if (!hasSubset) summary = "Same as the workspace"
  else if (selected.length > 0) summary = selected.map(labelOf).join(", ")
  return (
    <SettingsDisclosure setting="subagent-models" summary={summary}>
      <SettingCheckboxList
        aria-labelledby={ids.label}
        aria-describedby={ids.description}
        disabled={isLoading || workspaceSettings == null}
        selected={selected}
        onCheckedChange={toggle}
        items={workspaceModels.map((modelId) => {
          const entry = entryOf(modelId)
          const onlyOne = selected.includes(modelId) && selected.length === 1
          return {
            value: modelId,
            label: entry ? <ModelName entry={entry} /> : labelOf(modelId),
            trailing: entry ? <ModelPriceTag entry={entry} /> : undefined,
            disabled: onlyOne,
            describedBy: onlyOne ? LAST_MODEL_NOTE_ID : undefined,
          }
        })}
      />
      {workspaceSettings != null && delegationOff && (
        <SettingNotice icon={CircleAlert} role="status">
          None of the models you picked are in your workspace&apos;s set any more, so nothing can be delegated for you
          until you choose one above.
        </SettingNotice>
      )}
      {selected.length === 1 && !delegationOff && (
        <p id={LAST_MODEL_NOTE_ID} className={SETTING_MUTED_NOTE_TEXT}>
          Keep at least one model.
        </p>
      )}
    </SettingsDisclosure>
  )
}
