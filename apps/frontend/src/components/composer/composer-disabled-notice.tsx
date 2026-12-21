import { Archive, ArrowUp, Mic, Plus, Type, type LucideIcon } from "@/components/icons"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { cn } from "@/lib/utils"
import { COLLAPSED_COMPOSER_ROW, COMPOSER_FRAME } from "./collapsed-composer-bar"

export interface ComposerDisabledReason {
  text: string
  icon: LucideIcon
}

export const ARCHIVED_REASON: ComposerDisabledReason = {
  text: "Archived, so you can read but not reply",
  icon: Archive,
}

export const ROOT_ARCHIVED_REASON: ComposerDisabledReason = {
  text: "Archived with its parent, so you can read but not reply",
  icon: Archive,
}

export function conversationArchivedReason(archived: {
  ownArchived: boolean
  ancestorArchived: boolean
}): ComposerDisabledReason | undefined {
  if (archived.ownArchived) return ARCHIVED_REASON
  if (archived.ancestorArchived) return ROOT_ARCHIVED_REASON
  return undefined
}

const DIMMED_TOOLS = [
  { id: "add", icon: Plus },
  { id: "mic", icon: Mic },
  { id: "format", icon: Type },
] as const

export function ComposerDisabledNotice({ reason, singleRow }: { reason: ComposerDisabledReason; singleRow?: boolean }) {
  const isMobile = useIsMobileOrCoarse() || !!singleRow
  const Icon = reason.icon
  const send = (
    <span
      aria-hidden="true"
      className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-control bg-background/60 text-muted-foreground"
    >
      <ArrowUp className="h-4 w-4" />
    </span>
  )
  return (
    <div
      data-testid="composer-disabled"
      className={cn(COMPOSER_FRAME, "flex select-none flex-col", isMobile ? "px-3 py-2" : "gap-2 p-3")}
    >
      <div className={cn(COLLAPSED_COMPOSER_ROW, "text-sm text-muted-foreground")}>
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="min-w-0 flex-1">{reason.text}</p>
        {isMobile && send}
      </div>
      {!isMobile && (
        <div aria-hidden="true" className="flex items-center justify-end gap-1 text-muted-foreground/50">
          {DIMMED_TOOLS.map(({ id, icon: Tool }) => (
            <span key={id} className="inline-flex h-[30px] w-[30px] items-center justify-center">
              <Tool className="h-4 w-4" />
            </span>
          ))}
          {send}
        </div>
      )}
    </div>
  )
}
