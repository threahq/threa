import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

export function PaneSubtitleButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "relative inline-flex min-w-0 items-center gap-1 rounded-inline text-xs text-muted-foreground transition-colors",
        "hover:text-foreground focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        "after:absolute after:-inset-x-1 after:-inset-y-1 after:content-[''] [@media(pointer:coarse)]:after:-inset-y-2",
        className
      )}
    />
  )
}
