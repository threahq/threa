import { CornerDownRight } from "@/components/icons"
import type { MovedFromProvenance } from "@threahq/types"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { RelativeTime } from "@/components/relative-time"
import { useActors } from "@/hooks"
import { cn } from "@/lib/utils"

interface MovedFromIndicatorProps {
  workspaceId: string
  movedFrom: MovedFromProvenance
  onClick?: () => void
}

function formatSourceName(displayName: string | null, slug: string | null): string | null {
  if (displayName) return displayName
  if (slug) return `#${slug}`
  return null
}

export function MovedFromIndicator({ workspaceId, movedFrom, onClick }: MovedFromIndicatorProps) {
  const { getActorName } = useActors(workspaceId)
  const moverName = getActorName(movedFrom.movedBy, movedFrom.movedByType)
  const sourceName = formatSourceName(movedFrom.sourceStreamDisplayName, movedFrom.sourceStreamSlug)
  const ariaLabel = sourceName ? `Moved from ${sourceName}` : "Moved from another stream"

  const tooltipContent = (
    <TooltipContent side="top" className="text-xs">
      {sourceName ? (
        <>
          Moved here by {moverName} from <span className="font-medium">{sourceName}</span>{" "}
          <RelativeTime date={movedFrom.movedAt} />
        </>
      ) : (
        <>
          Moved here by {moverName} <RelativeTime date={movedFrom.movedAt} />
        </>
      )}
    </TooltipContent>
  )

  if (onClick) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              onClick()
            }}
            aria-label={ariaLabel}
            className={cn(
              "inline-flex items-center text-muted-foreground hover:text-foreground cursor-pointer",
              "rounded-inline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            )}
          >
            <CornerDownRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        {tooltipContent}
      </Tooltip>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="inline-flex items-center text-muted-foreground hover:text-foreground cursor-default rounded-inline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
          aria-label={ariaLabel}
        >
          <CornerDownRight className="h-3 w-3" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      {tooltipContent}
    </Tooltip>
  )
}
