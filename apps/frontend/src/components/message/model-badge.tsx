import { Sparkles } from "lucide-react"
import { modelDisplayName } from "@/lib/model-display"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export function ModelBadge({ modelId }: { modelId: string }) {
  const label = modelDisplayName(modelId)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-px text-[10px] font-semibold text-muted-foreground">
          <Sparkles className="size-2.5" aria-hidden="true" />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent>Delegated to {label} for this thread</TooltipContent>
    </Tooltip>
  )
}
