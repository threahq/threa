import { Quote, MessageSquareDashed, ChevronDown } from "@/components/icons"
import { cn } from "@/lib/utils"
import type { SwipeArm } from "@/hooks/use-swipe-action"

interface SwipeRevealProps {
  locked: boolean
  arm: SwipeArm
  canPullDown: boolean
}

export function SwipeReveal({ locked, arm, canPullDown }: SwipeRevealProps) {
  const down = arm === "down"
  return (
    <div className="absolute inset-y-0 right-0 flex items-center gap-2 pr-4" data-swipe-arm={arm}>
      <Quote className={cn("h-5 w-5 transition-colors", locked && !down ? "text-primary" : "text-muted-foreground")} />
      {canPullDown && (
        <span
          className={cn(
            "flex items-center gap-0.5 transition-opacity",
            down ? "text-primary" : "text-muted-foreground",
            locked ? "opacity-100" : "opacity-40"
          )}
        >
          <ChevronDown className="h-3 w-3" />
          <MessageSquareDashed className="h-4 w-4" />
        </span>
      )}
    </div>
  )
}
