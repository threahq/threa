import { useId } from "react"
import type { ModelCatalogEntry } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { SelectGroup, SelectItem, SelectLabel } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { availableSuccessor, groupModels, isModelSelectable, modelGroupCaption, modelSubline } from "./model-groups"
import { MODEL_GROUP_HEADING_CLASS, ModelGroupHeadingText, ModelName, ModelPriceTag } from "./model-row"

const COARSE_ROW = "[@media(pointer:coarse)]:min-h-11"

export function ModelSelectGroups({
  models,
  catalog,
}: {
  models: readonly ModelCatalogEntry[]
  catalog: readonly ModelCatalogEntry[]
}) {
  const hasPrices = models.some((entry) => entry.price !== null)
  return groupModels(models).map((group, index) => (
    <SelectGroup key={group.id}>
      <SelectLabel className={cn(MODEL_GROUP_HEADING_CLASS, "pb-1 pl-2 pt-2")}>
        <ModelGroupHeadingText label={group.label} caption={modelGroupCaption(group, index === 0, hasPrices)} />
      </SelectLabel>
      {group.entries.map((entry) => (
        <SelectItem
          key={entry.id}
          value={entry.id}
          disabled={!isModelSelectable(entry)}
          description={modelSubline(entry, catalog)}
          trailing={<ModelPriceTag entry={entry} />}
          className={COARSE_ROW}
        >
          <ModelName entry={entry} />
        </SelectItem>
      ))}
    </SelectGroup>
  ))
}

export function OlderModelHint({
  modelId,
  catalog,
  onSwitch,
}: {
  modelId: string | null
  catalog: readonly ModelCatalogEntry[]
  onSwitch: (successorId: string) => void
}) {
  const textId = useId()
  const successor = availableSuccessor(
    catalog.find((entry) => entry.id === modelId),
    catalog
  )
  if (!successor) return null
  return (
    <div className="flex w-full items-center gap-3 rounded-control bg-primary/10 py-1.5 pl-3 pr-1.5 text-xs sm:w-72">
      <p id={textId} className="min-w-0 flex-1">
        {successor.label} replaces this model.
      </p>
      <Button
        type="button"
        size="sm"
        className={cn("h-7 shrink-0 px-3 text-xs", COARSE_ROW)}
        aria-describedby={textId}
        onClick={() => onSwitch(successor.id)}
      >
        Switch
      </Button>
    </div>
  )
}
