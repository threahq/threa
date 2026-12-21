import { ConversationIcon, X } from "@/components/icons"

const CONVERSATION_REPLY_STRIP_CLASS_NAME =
  "mb-1.5 flex items-center gap-1.5 rounded-control border border-border/60 bg-muted/50 px-2 py-1 text-xs text-muted-foreground"

interface ConversationReplyStripProps {
  title: string
  onCancel?: () => void
}

export function ConversationReplyStrip({ title, onCancel }: ConversationReplyStripProps) {
  return (
    <div data-testid="conversation-reply-strip" className={CONVERSATION_REPLY_STRIP_CLASS_NAME}>
      <ConversationIcon className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">
        Replying in <span className="font-medium">{title}</span>
      </span>
      {onCancel ? (
        <button
          type="button"
          aria-label="Cancel reply in conversation"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onCancel}
          className="ml-auto shrink-0 rounded-control p-0.5 hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  )
}

export function ConversationReplyStripPlaceholder() {
  return (
    <div
      data-testid="conversation-reply-strip-placeholder"
      aria-hidden="true"
      className={`${CONVERSATION_REPLY_STRIP_CLASS_NAME} invisible pointer-events-none`}
    >
      <span>&nbsp;</span>
    </div>
  )
}
