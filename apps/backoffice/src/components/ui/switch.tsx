import * as React from "react"

import { cn } from "@/lib/utils"

const Switch = React.forwardRef<HTMLInputElement, Omit<React.ComponentProps<"input">, "type" | "role">>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      type="checkbox"
      role="switch"
      className={cn(
        "relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-[hsl(222_3%_52%)] transition-colors dark:bg-[hsl(227_3%_45%)]",
        "before:absolute before:left-0.5 before:top-0.5 before:size-5 before:rounded-full before:bg-background before:shadow-sm before:transition-transform",
        "checked:bg-control checked:before:translate-x-5 dark:checked:bg-control",
        "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none motion-reduce:before:transition-none",
        className
      )}
      {...props}
    />
  )
)
Switch.displayName = "Switch"

export { Switch }
