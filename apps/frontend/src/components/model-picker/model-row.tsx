import type { ReactNode } from "react"
import { Lock } from "@/components/icons"
import type { ModelCatalogEntry } from "@threahq/types"
import { cn } from "@/lib/utils"
import { ModelLabLogo } from "./model-lab-logo"
import { formatModelPrice } from "./model-groups"

export const MODEL_GROUP_HEADING_CLASS =
  "flex items-baseline justify-between gap-3 text-xs font-medium text-muted-foreground"

export function ModelName({ entry }: { entry: ModelCatalogEntry }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ModelLabLogo lab={entry.lab} label={entry.label} />
      <span className="truncate">{entry.label}</span>
    </span>
  )
}

export function ModelPriceTag({ entry }: { entry: ModelCatalogEntry }) {
  const price = formatModelPrice(entry.price)
  const locked = entry.access === "plan_locked"
  if (price === null && !locked) return null
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap font-mono text-xs text-muted-foreground">
      {locked && <Lock aria-hidden className="size-3" />}
      {price}
    </span>
  )
}

export function ModelGroupHeadingText({ label, caption }: { label: string; caption: string | null }): ReactNode {
  return (
    <>
      <span>{label}</span>
      {caption && <span className="font-normal">{caption}</span>}
    </>
  )
}

export function ModelGroupHeading({
  id,
  label,
  caption,
  className,
}: {
  id: string
  label: string
  caption: string | null
  className?: string
}) {
  return (
    <p id={id} className={cn(MODEL_GROUP_HEADING_CLASS, className)}>
      <ModelGroupHeadingText label={label} caption={caption} />
    </p>
  )
}
