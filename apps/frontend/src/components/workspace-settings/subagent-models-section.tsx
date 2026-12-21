import { useId } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  DEFAULT_SUBAGENT_MODELS,
  DEFAULT_WORKSPACE_SETTINGS,
  type ModelCatalogEntry,
  type WorkspaceSettings,
} from "@threahq/types"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { useWorkspaceModels, workspaceModelKeys } from "@/hooks/use-workspace-models"
import { useWorkspaceSettingMutation } from "@/hooks/use-workspace-setting-mutation"
import { personaKeys } from "@/hooks/use-personas"
import { modelDisplayName } from "@/lib/model-display"
import { CircleAlert } from "@/components/icons"
import { SettingNotice, SettingsDisclosure, SwitchSetting, settingIds } from "@/components/settings/setting-primitives"
import { SettingCheckboxList, type CheckboxListItem } from "@/components/settings/setting-lists"
import {
  groupModels,
  isModelSelectable,
  modelGroupCaption,
  modelSubline,
  type ModelGroup,
} from "@/components/model-picker/model-groups"
import { ModelGroupHeading, ModelName, ModelPriceTag } from "@/components/model-picker/model-row"
import { accessDescription, useWorkspaceAccess, type WorkspaceAccess } from "./workspace-permission"

const NO_LONGER_OFFERED = "No longer offered. Untick to drop it."

function canonicalOrder(displayed: readonly string[]): string[] {
  const shown = new Set(displayed)
  return [...new Set([...DEFAULT_SUBAGENT_MODELS.filter((id) => shown.has(id)), ...displayed])]
}

function PremiumModelsSwitch({
  workspaceId,
  access,
  settings,
}: {
  workspaceId: string
  access: WorkspaceAccess
  settings: WorkspaceSettings | null
}) {
  const queryClient = useQueryClient()
  const mutation = useWorkspaceSettingMutation(
    workspaceId,
    "premiumModels",
    "Failed to save the premium models setting"
  )
  const refreshModelAccess = () => {
    void queryClient.invalidateQueries({ queryKey: workspaceModelKeys.list(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: [...personaKeys.all, "config", workspaceId] })
  }
  return (
    <SwitchSetting
      setting="workspace-premium-models"
      checked={settings?.premiumModels ?? DEFAULT_WORKSPACE_SETTINGS.premiumModels}
      loading={!access.known}
      disabled={!access.allowed || settings == null || mutation.isPending}
      description={accessDescription("workspace-premium-models", access)}
      onCheckedChange={(checked) => mutation.mutate(checked, { onSettled: refreshModelAccess })}
    />
  )
}

function ModelGroupChecklist({
  group,
  caption,
  catalog,
  selected,
  disabled,
  sectionLabelId,
  onCheckedChange,
}: {
  group: ModelGroup
  caption: string | null
  catalog: readonly ModelCatalogEntry[]
  selected: readonly string[]
  disabled: boolean
  sectionLabelId: string
  onCheckedChange: (modelId: string, checked: boolean) => void
}) {
  const headingId = useId()
  return (
    <div className="space-y-1">
      <ModelGroupHeading id={headingId} label={group.label} caption={caption} />
      <SettingCheckboxList
        aria-labelledby={`${sectionLabelId} ${headingId}`}
        disabled={disabled}
        selected={selected}
        onCheckedChange={onCheckedChange}
        items={group.entries.map(
          (entry): CheckboxListItem<string> => ({
            value: entry.id,
            label: <ModelName entry={entry} />,
            description: modelSubline(entry, catalog) ?? undefined,
            trailing: <ModelPriceTag entry={entry} />,
            disabled: !isModelSelectable(entry) && !selected.includes(entry.id),
          })
        )}
      />
    </div>
  )
}

export function SubagentModelsSection({ workspaceId }: { workspaceId: string }) {
  const access = useWorkspaceAccess(workspaceId)
  const settings = useCachedWorkspaceBootstrap(workspaceId)?.workspaceSettings ?? null
  const selected = settings?.subagentModels ?? DEFAULT_SUBAGENT_MODELS
  const models = useWorkspaceModels(workspaceId)
  const catalog = models.data
  const groups = catalog ? groupModels(catalog) : []
  const catalogIds = new Set(catalog?.map((entry) => entry.id))
  const unlisted = selected.filter((id) => !catalogIds.has(id))
  const order = canonicalOrder([...groups.flatMap((group) => group.entries.map((entry) => entry.id)), ...unlisted])
  const hasPrices = catalog?.some((entry) => entry.price !== null) ?? false
  const sectionLabelId = settingIds("workspace-subagent-models").label

  const mutation = useWorkspaceSettingMutation(workspaceId, "subagentModels", "Failed to save the delegation models")
  const disabled = !access.allowed || settings == null || catalog === undefined || mutation.isPending

  const toggle = (modelId: string, next: boolean) => {
    const updated = new Set(selected)
    if (next) updated.add(modelId)
    else updated.delete(modelId)
    mutation.mutate(order.filter((id) => updated.has(id)))
  }

  const allowedCount = order.filter((id) => selected.includes(id)).length
  const summary =
    settings != null && allowedCount === 0
      ? "None allowed, so agents can't delegate to another model"
      : `${allowedCount} of ${order.length} models allowed`

  return (
    <>
      <PremiumModelsSwitch workspaceId={workspaceId} access={access} settings={settings} />
      <SettingsDisclosure
        setting="workspace-subagent-models"
        summary={summary}
        description={accessDescription("workspace-subagent-models", access)}
      >
        {models.isError && (
          <SettingNotice icon={CircleAlert} role="status">
            Couldn&apos;t load the models. Reload to try again.
          </SettingNotice>
        )}
        {groups.map((group, index) => (
          <ModelGroupChecklist
            key={group.id}
            group={group}
            caption={modelGroupCaption(group, index === 0, hasPrices)}
            catalog={catalog ?? []}
            selected={selected}
            disabled={disabled}
            sectionLabelId={sectionLabelId}
            onCheckedChange={toggle}
          />
        ))}
        {unlisted.length > 0 && (
          <SettingCheckboxList
            aria-labelledby={sectionLabelId}
            disabled={disabled}
            selected={selected}
            onCheckedChange={toggle}
            items={unlisted.map((id) => ({
              value: id,
              label: modelDisplayName(id),
              description: catalog ? NO_LONGER_OFFERED : undefined,
            }))}
          />
        )}
      </SettingsDisclosure>
    </>
  )
}
