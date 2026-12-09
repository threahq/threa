import { cn } from "@/lib/utils"

interface TopbarLoadingIndicatorProps {
  visible: boolean
  className?: string
}

export function TopbarLoadingIndicator({ visible, className }: TopbarLoadingIndicatorProps) {
  return (
    <div
      className={cn(
        "absolute bottom-0 left-0 right-0 h-[2px] overflow-hidden",
        "transition-opacity duration-200",
        visible ? "opacity-100" : "opacity-0",
        className
      )}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={undefined}
      aria-label="Loading"
      aria-hidden={!visible}
    >
      <div className="absolute inset-0 bg-border/50" />

      <div
        className={cn(
          "absolute inset-y-0 w-1/3",
          "bg-gradient-to-r from-transparent via-primary to-transparent",
          visible && "animate-topbar-shimmer"
        )}
        style={{
          background: `linear-gradient(
            90deg,
            transparent 0%,
            hsl(var(--primary) / 0.7) 50%,
            transparent 100%
          )`,
        }}
      />
    </div>
  )
}
