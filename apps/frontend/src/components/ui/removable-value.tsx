import type { HTMLAttributes, MouseEvent, ReactNode } from "react"
import { X } from "@/components/icons"
import { cn } from "@/lib/utils"

interface RemovableValueProps extends HTMLAttributes<HTMLSpanElement> {
  children: ReactNode
  removeLabel: string
  onRemove: (event: MouseEvent<HTMLButtonElement>) => void
  removeDisabled?: boolean
  removeButtonProps?: Record<`data-${string}`, string>
}

export function RemovableValue({
  children,
  removeLabel,
  onRemove,
  removeDisabled,
  removeButtonProps,
  className,
  ...props
}: RemovableValueProps) {
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-0.5 text-foreground", className)} {...props}>
      {children}
      <button
        {...removeButtonProps}
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        disabled={removeDisabled}
        className="-my-1 inline-flex shrink-0 items-center justify-center rounded-inline p-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 [@media(pointer:coarse)]:-my-[15px] [@media(pointer:coarse)]:-ml-[11px] [@media(pointer:coarse)]:-mr-[15px] [@media(pointer:coarse)]:p-[15px]"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </span>
  )
}
