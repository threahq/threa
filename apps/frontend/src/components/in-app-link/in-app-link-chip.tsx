import { type ComponentType, type ReactNode } from "react"
import { Link2 } from "@/components/icons"
import { cn } from "@/lib/utils"
import { chipBase, triggerStyles } from "@/lib/markdown/chip-styles"

const inlineChip = "inline-flex max-w-[16rem] items-center gap-1 align-bottom"

export function InAppLinkChip({
  icon: Icon,
  prefix,
  label,
  className,
}: {
  icon?: ComponentType<{ className?: string }>
  prefix?: ReactNode
  label: ReactNode
  className?: string
}) {
  if (prefix) {
    return (
      <span className={cn(chipBase, triggerStyles.channel, className)} data-type="in-app-link-chip">
        {prefix}
        {label}
      </span>
    )
  }

  const ChipIcon = Icon ?? Link2
  return (
    <span className={cn(chipBase, inlineChip, triggerStyles.channel, className)} data-type="in-app-link-chip">
      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
        <ChipIcon className="h-3 w-3" aria-hidden="true" />
      </span>
      <span className="truncate">{label}</span>
    </span>
  )
}
