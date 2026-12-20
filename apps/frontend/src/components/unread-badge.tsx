import { RollingNumber } from "@/components/rolling-number"
import { cn } from "@/lib/utils"

interface UnreadBadgeProps {
  count: number
  maxCount?: number
  className?: string
}

export function UnreadBadge({ count, maxCount = 99, className }: UnreadBadgeProps) {
  if (count <= 0) return null

  return (
    <span
      className={cn(
        "inline-flex items-center justify-end text-xs font-semibold tabular-nums text-foreground",
        className
      )}
    >
      <RollingNumber value={count} format={(n) => (n > maxCount ? `${maxCount}+` : String(n))} />
    </span>
  )
}
