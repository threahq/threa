import { LoaderCircle, TriangleAlert } from "@/components/icons"
import type { SearchRefinement } from "@threahq/types"
import { RemovableValue } from "@/components/ui/removable-value"
import { serializeRefine } from "@/lib/search-query-parser"
import { cn } from "@/lib/utils"

type RefineChipState = "idle" | "pending" | "failed"

interface SearchRefineChipsProps {
  refines: SearchRefinement[]
  conversationTitles: Map<string, string>
  onRemove: (index: number) => void
  onEdit?: (index: number) => void
  pending?: boolean
  failed?: boolean
}

export function SearchRefineChips({
  refines,
  conversationTitles,
  onRemove,
  onEdit,
  pending = false,
  failed = false,
}: SearchRefineChipsProps) {
  if (refines.length === 0) return null

  return (
    <div className="contents">
      {refines.map((refine, index) => {
        const state = chipState(index === refines.length - 1, pending, failed)
        const key = serializeRefine(refine)
        const label = refineLabel(refine, conversationTitles)
        const editable = typeof refine === "string" && onEdit !== undefined
        return (
          <RemovableValue
            key={`${key}-${index}`}
            className={cn("gap-1 text-xs", state === "failed" && "text-destructive")}
            removeLabel={`Remove refinement ${label}`}
            onRemove={() => onRemove(index)}
            data-search-refine={key}
            data-search-refine-state={state === "idle" ? undefined : state}
          >
            <RefineChipIcon state={state} />
            {editable ? (
              <button
                type="button"
                className="min-w-0 truncate hover:underline"
                title={label}
                onClick={() => onEdit(index)}
              >
                {label}
              </button>
            ) : (
              <span className="min-w-0 truncate" title={label}>
                {label}
              </span>
            )}
          </RemovableValue>
        )
      })}
    </div>
  )
}

function refineLabel(refine: SearchRefinement, conversationTitles: Map<string, string>): string {
  if (typeof refine === "string") return refine
  const action = refine.kind === "more" ? "More like" : "Drop"
  return `${action} ${conversationTitles.get(refine.conversationId) ?? "this conversation"}`
}

function chipState(isNewest: boolean, pending: boolean, failed: boolean): RefineChipState {
  if (!isNewest) return "idle"
  if (pending) return "pending"
  if (failed) return "failed"
  return "idle"
}

function RefineChipIcon({ state }: { state: RefineChipState }) {
  if (state === "pending") {
    return <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Refining" />
  }
  if (state === "failed") {
    return <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-label="Refinement failed" />
  }
  return null
}
