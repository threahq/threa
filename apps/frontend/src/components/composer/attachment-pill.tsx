import { useState, type ComponentType, type KeyboardEvent, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { Anchor, X } from "@/components/icons"
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export type AttachmentPillStatus = "default" | "pending" | "error"

export interface AttachmentPillProps {
  icon: ComponentType<{ className?: string }>
  label: string
  secondary?: ReactNode
  status?: AttachmentPillStatus
  tooltip?: ReactNode
  thumbnailSrc?: string
  spinning?: boolean
  onRemove?: () => void
  onActivate?: () => void
  href?: string
  removeLabel?: string
  activateLabel?: string
  current?: boolean
  progress?: number
  labelMaxWidth?: string
  referenceCount?: number
  className?: string
}

const STATUS_STYLES: Record<AttachmentPillStatus, string> = {
  default: "border border-primary/30 bg-card text-primary",
  pending: "border border-dashed border-muted-foreground/40 bg-card text-muted-foreground",
  error: "border border-destructive bg-card text-destructive",
}

const STATUS_REMOVE_HOVER: Record<AttachmentPillStatus, string> = {
  default: "hover:bg-primary/20",
  pending: "hover:bg-muted",
  error: "hover:bg-destructive/20",
}

const SECONDARY_TONE: Record<AttachmentPillStatus, string> = {
  default: "text-primary/70",
  pending: "text-muted-foreground",
  error: "text-destructive/80",
}

function PillLeading({
  icon: Icon,
  thumbnailSrc,
  spin,
  anchored,
}: {
  icon: ComponentType<{ className?: string }>
  thumbnailSrc?: string
  spin: boolean
  anchored: boolean
}) {
  const [failed, setFailed] = useState(false)
  if (thumbnailSrc && !failed) {
    return (
      <span className="flex h-5 w-5 shrink-0 items-center justify-center">
        <img
          src={thumbnailSrc}
          alt=""
          draggable={false}
          onError={() => setFailed(true)}
          className="h-5 w-5 rounded-inline object-cover"
        />
      </span>
    )
  }
  return (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center">
      {anchored ? <Anchor className="h-3.5 w-3.5" /> : <Icon className={cn("h-3.5 w-3.5", spin && "animate-spin")} />}
    </span>
  )
}

export function PillProgressBar({ progress, label }: { progress: number; label: string }) {
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(Math.min(1, Math.max(0, progress)) * 100)}
      aria-label={`Uploading ${label}`}
      className="absolute inset-x-0 bottom-0 h-[3px] bg-muted-foreground/15"
    >
      <span
        className="block h-full rounded-r-full bg-primary/70 transition-[width] duration-300 ease-out"
        style={{ width: `${Math.min(1, Math.max(0, progress)) * 100}%` }}
      />
    </span>
  )
}

export function AttachmentPill({
  icon,
  label,
  secondary,
  status = "default",
  tooltip,
  thumbnailSrc,
  spinning,
  onRemove,
  onActivate,
  href,
  removeLabel,
  activateLabel,
  current,
  progress,
  labelMaxWidth = "max-w-[160px]",
  referenceCount = 0,
  className,
}: AttachmentPillProps) {
  const baseStyles =
    "relative inline-flex h-8 items-center gap-2 overflow-hidden rounded-control px-3 text-xs select-none"
  const statusStyles = STATUS_STYLES[status]

  const showProgress = typeof progress === "number" && progress >= 0 && progress < 1
  const spin = spinning ?? status === "pending"
  const anchored = referenceCount > 0 && !spin && status !== "error"

  const inner = (
    <>
      <PillLeading icon={icon} thumbnailSrc={thumbnailSrc} spin={spin} anchored={anchored} />
      <span className={cn("truncate", labelMaxWidth)}>{label}</span>
      {referenceCount > 1 && (
        <span role="img" className={SECONDARY_TONE[status]} aria-label={`${referenceCount} references in this message`}>
          {`\u00d7${referenceCount}`}
        </span>
      )}
      {secondary != null && <span className={SECONDARY_TONE[status]}>{secondary}</span>}
      {onRemove && (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onRemove()
          }}
          className={cn(
            "ml-0.5 rounded-full p-1 opacity-60 hover:opacity-100 transition-opacity",
            STATUS_REMOVE_HOVER[status]
          )}
          aria-label={removeLabel ?? "Remove"}
        >
          <X className="h-3 w-3" />
        </button>
      )}
      {showProgress && <PillProgressBar progress={progress} label={label} />}
    </>
  )

  let pill: ReactNode
  if (href) {
    pill = (
      <Link
        to={href}
        className={cn(baseStyles, statusStyles, "cursor-pointer hover:brightness-110 transition-[filter]", className)}
      >
        {inner}
      </Link>
    )
  } else if (onActivate) {
    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        onActivate()
      }
    }
    pill = (
      <div
        role="button"
        tabIndex={0}
        aria-label={activateLabel ?? label}
        aria-current={current || undefined}
        onClick={onActivate}
        onKeyDown={handleKeyDown}
        className={cn(
          baseStyles,
          statusStyles,
          "cursor-pointer hover:brightness-110 transition-[filter] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary",
          className
        )}
      >
        {inner}
      </div>
    )
  } else {
    pill = <div className={cn(baseStyles, statusStyles, className)}>{inner}</div>
  }

  if (!tooltip) return pill

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{pill}</TooltipTrigger>
        <TooltipContent side="top" className="max-w-[260px]">
          {typeof tooltip === "string" ? <p className="text-sm">{tooltip}</p> : tooltip}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
