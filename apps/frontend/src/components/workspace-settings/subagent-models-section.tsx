import { DEFAULT_SUBAGENT_MODELS, SUBAGENT_MODEL_CATALOG, type SubagentModelCatalogEntry } from "@threahq/types"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { useWorkspaceSettingMutation } from "@/hooks/use-workspace-setting-mutation"
import { modelDisplayName, subagentModelPrice } from "@/lib/model-display"
import { badgeVariants } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { SettingsDisclosure, settingIds } from "@/components/settings/setting-primitives"
import { SettingCheckboxList } from "@/components/settings/setting-lists"
import { accessDescription, useWorkspaceAccess } from "./workspace-permission"

function pickerRows(selected: string[]): Array<{ id: string; label: string; entry: SubagentModelCatalogEntry | null }> {
  const catalogIds = new Set(SUBAGENT_MODEL_CATALOG.map((entry) => entry.id))
  return [
    ...SUBAGENT_MODEL_CATALOG.map((entry) => ({ id: entry.id, label: entry.label, entry })),
    ...selected.filter((id) => !catalogIds.has(id)).map((id) => ({ id, label: modelDisplayName(id), entry: null })),
  ]
}

export function SubagentModelsSection({ workspaceId }: { workspaceId: string }) {
  const access = useWorkspaceAccess(workspaceId)
  const settings = useCachedWorkspaceBootstrap(workspaceId)?.workspaceSettings ?? null
  const selected = settings?.subagentModels ?? DEFAULT_SUBAGENT_MODELS
  const rows = pickerRows(selected)

  const mutation = useWorkspaceSettingMutation(workspaceId, "subagentModels", "Failed to save the delegation models")

  const toggle = (modelId: string, next: boolean) => {
    const updated = new Set(selected)
    if (next) updated.add(modelId)
    else updated.delete(modelId)
    mutation.mutate(rows.map((row) => row.id).filter((id) => updated.has(id)))
  }

  const allowedCount = rows.filter((row) => selected.includes(row.id)).length
  const summary =
    settings != null && allowedCount === 0
      ? "None allowed, so agents can't delegate to another model"
      : `${allowedCount} of ${rows.length} models allowed`

  return (
    <SettingsDisclosure
      setting="workspace-subagent-models"
      summary={summary}
      description={accessDescription("workspace-subagent-models", access)}
    >
      <SettingCheckboxList
        aria-labelledby={settingIds("workspace-subagent-models").label}
        disabled={!access.allowed || settings == null || mutation.isPending}
        selected={selected}
        onCheckedChange={toggle}
        items={rows.map(({ id, label, entry }) => ({
          value: id,
          label: (
            <>
              {label}
              {entry?.tier === "premium" && (
                <span className={cn(badgeVariants({ variant: "outline" }), "ml-2 align-middle")}>Premium</span>
              )}
            </>
          ),
          description: entry ? subagentModelPrice(entry) : "No longer offered. Untick to drop it.",
        }))}
      />
    </SettingsDisclosure>
  )
}
