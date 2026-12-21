import { EditIcon } from "@/components/icons"
import { cn } from "@/lib/utils"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

interface DraftIndicatorProps {
  className?: string
}

export function DraftIndicator({ className }: DraftIndicatorProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label="Unsent draft"
          className={cn("flex-shrink-0 text-muted-foreground cursor-default", className)}
        >
          <EditIcon className="h-3 w-3" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="text-xs">
        Unsent draft
      </TooltipContent>
    </Tooltip>
  )
}
