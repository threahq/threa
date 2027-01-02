import { type Ref } from "react"
import { Paperclip, EditIcon } from "@/components/icons"
import { cn } from "@/lib/utils"
import type { ScopeDraftPreview } from "@/hooks"

export const COMPOSER_FRAME = "rounded-surface bg-muted [--accent:var(--border)]"

const CARD_CLASS = cn(
  COMPOSER_FRAME,
  "flex w-full min-w-0 px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:text-foreground",
  "ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
)

export const COLLAPSED_COMPOSER_ROW = "flex items-center gap-2 min-h-[30px]"

const ROW_CLASS = cn(COLLAPSED_COMPOSER_ROW, "w-full")

export function CollapsedComposerBar({
  draft,
  placeholder,
  onClick,
  className,
  buttonRef,
  typeCaptureOpener,
}: {
  draft?: ScopeDraftPreview | null
  placeholder: string
  onClick: () => void
  className?: string
  buttonRef?: Ref<HTMLButtonElement>
  typeCaptureOpener?: boolean
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-composer-opener={typeCaptureOpener ? "" : undefined}
      onClick={onClick}
      className={cn(CARD_CLASS, className)}
    >
      <span className={ROW_CLASS}>
        {draft ? (
          <CollapsedDraftPreview draft={draft} />
        ) : (
          <span className="min-w-0 flex-1 truncate">{placeholder}</span>
        )}
      </span>
    </button>
  )
}

function CollapsedDraftPreview({ draft }: { draft: ScopeDraftPreview }) {
  return (
    <>
      <EditIcon aria-label="Unsent draft" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      {draft.preview ? (
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{draft.preview}</span>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1 truncate text-muted-foreground">
          <Paperclip className="h-3.5 w-3.5 shrink-0" />
          {draft.attachmentCount} attachment{draft.attachmentCount === 1 ? "" : "s"}
        </span>
      )}
    </>
  )
}
