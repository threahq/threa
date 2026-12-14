import type { ModelOption } from "./persona-form"
import { SelectItem } from "@/components/ui/select"

export function ModelSelectItem({ option }: { option: ModelOption }) {
  return (
    <SelectItem value={option.id}>
      {option.label}
      {option.singleRegion && <span className="text-muted-foreground"> · can only run in one region</span>}
    </SelectItem>
  )
}
