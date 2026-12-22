import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const surfaceVariants = cva("", {
  variants: {
    kind: {
      raised: "border bg-card",
      sunken: "surface-sunken bg-muted/60",
      media: "surface-sunken bg-muted/60 outline outline-1 -outline-offset-1 outline-foreground/[0.08]",
    },
    radius: {
      surface: "rounded-surface",
      control: "rounded-control",
    },
  },
  defaultVariants: {
    radius: "surface",
  },
})

type SurfaceVariants = VariantProps<typeof surfaceVariants>

interface SurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  kind: NonNullable<SurfaceVariants["kind"]>
  radius?: SurfaceVariants["radius"]
}

const Surface = React.forwardRef<HTMLDivElement, SurfaceProps>(({ kind, radius, className, ...props }, ref) => {
  return <div ref={ref} className={cn(surfaceVariants({ kind, radius }), className)} {...props} />
})
Surface.displayName = "Surface"

export { Surface, surfaceVariants }
