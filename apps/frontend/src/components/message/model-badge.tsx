import { modelDisplayName } from "@/lib/model-display"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export function ModelBadge({ modelId }: { modelId: string }) {
  const label = modelDisplayName(modelId)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="shrink-0 cursor-default text-xs text-muted-foreground">{label}</span>
      </TooltipTrigger>
      <TooltipContent>Delegated to {label} for this thread</TooltipContent>
    </Tooltip>
  )
}
