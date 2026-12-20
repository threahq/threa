import { forwardRef } from "react"
import { textTabClassName } from "@/components/ui/text-tab"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useCoarsePointer } from "@/hooks"
import { cn } from "@/lib/utils"

interface SearchRefineTriggerProps {
  open: boolean
  onToggle: () => void
  className?: string
}

const TOOLTIP =
  "Refine these results in plain words. Keep some, drop some, or say what should come first. Runs a model over the list, a few seconds."

export const SearchRefineTrigger = forwardRef<HTMLButtonElement, SearchRefineTriggerProps>(function SearchRefineTrigger(
  { open, onToggle, className },
  ref
) {
  const isCoarsePointer = useCoarsePointer()

  const trigger = (
    <button
      ref={ref}
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      onFocus={(event) => event.preventDefault()}
      className={cn(textTabClassName, "min-h-8 text-xs", open && "border-foreground text-foreground", className)}
    >
      Refine
    </button>
  )

  if (isCoarsePointer) return trigger

  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-xs text-xs">
        {TOOLTIP}
      </TooltipContent>
    </Tooltip>
  )
})
