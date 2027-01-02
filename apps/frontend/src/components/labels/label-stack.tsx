import { memo, type CSSProperties } from "react"
import { Link } from "react-router-dom"
import type { LabelableResourceType } from "@threahq/types"
import { cn } from "@/lib/utils"
import { useResourceLabelAssignments } from "@/hooks"
import { useInputMode } from "@/hooks/use-input-mode"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { LabelChip, LabelGlyphStack, labelFanReach } from "./label-chip"

const VISIBLE_CAP = 3

interface LabelStackProps {
  workspaceId: string
  resourceType: LabelableResourceType
  resourceId: string
  className?: string
}

export const LabelStack = memo(function LabelStack({
  workspaceId,
  resourceType,
  resourceId,
  className,
}: LabelStackProps) {
  const { labels } = useResourceLabelAssignments(workspaceId, resourceType, resourceId)
  const isTouch = useInputMode() === "touch"

  if (labels.length === 0) return null

  const visible = labels.slice(0, VISIBLE_CAP)
  const overflow = labels.length - VISIBLE_CAP
  const noun = labels.length === 1 ? "label" : "labels"
  const ariaLabel = `${labels.length} ${noun}: ${labels.map((label) => label.name).join(", ")}`
  const trigger = (
    <button
      type="button"
      aria-label={ariaLabel}
      className={cn(
        "label-fan -m-1 flex items-center rounded-control p-1",
        "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
      style={{ "--label-fan-reach": labelFanReach(visible.length, "md") } as CSSProperties}
    >
      <LabelGlyphStack labels={visible} size="md" />
      {overflow > 0 && (
        <span className="label-fan-shift ml-1 text-xs font-medium text-muted-foreground">+{overflow}</span>
      )}
    </button>
  )

  const fanOut = (
    <div className="flex max-h-[50dvh] flex-wrap gap-1.5 overflow-y-auto">
      {labels.map((label) => (
        <Link
          key={label.id}
          to={`/w/${workspaceId}/labels/${label.id}`}
          className="rounded-full transition-opacity hover:opacity-80 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LabelChip label={label} />
        </Link>
      ))}
    </div>
  )

  if (isTouch) {
    return (
      <Drawer>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent className="pb-[env(safe-area-inset-bottom)]">
          <DrawerHeader>
            <DrawerTitle>Labels</DrawerTitle>
          </DrawerHeader>
          <div className="px-4 pb-4">{fanOut}</div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <HoverCard openDelay={100} closeDelay={100}>
      <HoverCardTrigger asChild>{trigger}</HoverCardTrigger>
      <HoverCardContent align="start" className="w-auto max-w-xs p-2">
        {fanOut}
      </HoverCardContent>
    </HoverCard>
  )
})
