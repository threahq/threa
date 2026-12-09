import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { AlertCircle } from "lucide-react"
import type { ScheduledMessageView } from "@threahq/types"
import { cn } from "@/lib/utils"
import { stripMarkdownToInline } from "@/lib/markdown"
import { deviceTimezone, formatSendCountdown } from "@/lib/dates"
import { useStreamName } from "@/hooks/use-stream-name"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { useLongPress } from "@/hooks/use-long-press"
import { useUnsharedMessageFlavor } from "@/hooks/use-unshared-references"
import { UnsharedReferencePrompt } from "@/components/shared-messages/unshared-reference-prompt"
import { RelativeTime } from "@/components/relative-time"
import { EmojiText } from "@/components/workspace-emoji"
import { ScheduledActionDrawer } from "./scheduled-action-drawer"
import { ScheduledActions } from "./scheduled-actions"

interface ScheduledItemProps {
  scheduled: ScheduledMessageView
  workspaceId: string
  onEdit?: (id: string) => void
  onCancel?: (id: string) => void
  onSendNow?: (id: string) => void
}

export function ScheduledItem({ scheduled, workspaceId, onEdit, onCancel, onSendNow }: ScheduledItemProps) {
  const touchCapable = useTouchCapable()
  const timezone = deviceTimezone()

  const streamName = useStreamName(workspaceId, scheduled.streamId) ?? "stream"

  const preview = useMemo(
    () => stripMarkdownToInline(scheduled.contentMarkdown).trim() || "(empty)",
    [scheduled.contentMarkdown]
  )

  const scheduledFor = useMemo(() => new Date(scheduled.scheduledFor), [scheduled.scheduledFor])
  const labelOrSoon = formatSendCountdown(scheduledFor, new Date(), { timezone })

  const isPending = scheduled.status === "pending"
  const isFailed = scheduled.status === "failed"
  const isSent = scheduled.status === "sent"
  const isCancelled = scheduled.status === "cancelled"

  const sentLink =
    isSent && scheduled.sentMessageId ? `/w/${workspaceId}/s/${scheduled.streamId}?m=${scheduled.sentMessageId}` : null

  const unsharedFlavor = useUnsharedMessageFlavor(workspaceId, sentLink ? scheduled.sentMessageId : null)

  let verbPrefix = "Sending to"
  if (isSent) verbPrefix = "Sent to"
  else if (isCancelled) verbPrefix = "Cancelled for"

  const pendingLabel = isPending ? labelOrSoon : null

  const [drawerOpen, setDrawerOpen] = useState(false)
  const longPressEnabled = touchCapable && (isPending || isFailed)
  const longPress = useLongPress({
    enabled: longPressEnabled,
    onLongPress: () => setDrawerOpen(true),
  })

  const Content = (
    <>
      <div className="flex items-baseline gap-1.5 text-sm">
        <span className="text-muted-foreground">{verbPrefix}</span>
        <span className="truncate font-medium">{streamName}</span>
        {isFailed && (
          <span className="ml-1 inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-destructive">
            <AlertCircle className="h-3 w-3" />
            failed
          </span>
        )}
      </div>

      <p className={cn("mt-0.5 truncate text-xs text-muted-foreground", isFailed && "italic")}>
        {isFailed && scheduled.lastError ? scheduled.lastError : <EmojiText>{preview}</EmojiText>}
      </p>

      <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground/60">
        {pendingLabel && <span className="tabular-nums">{pendingLabel}</span>}
        {isSent && (
          <span className="inline-flex items-center gap-1">
            <span>Sent</span>
            <RelativeTime date={scheduled.statusChangedAt} terse />
          </span>
        )}
        {scheduled.attachmentIds.length > 0 && (
          <span>
            {scheduled.attachmentIds.length} attachment{scheduled.attachmentIds.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
    </>
  )

  const handleTap = () => {
    if (sentLink || isCancelled) return
    if (onEdit && (isPending || isFailed)) onEdit(scheduled.id)
  }

  return (
    <>
      <div
        className={cn(
          "group reveal-host flex items-start gap-3 border-b border-border/50 px-4 py-3 hover:bg-muted/40",
          isFailed && "border-l-4 border-l-destructive",
          longPress.isPressed && "bg-muted/40"
        )}
        onTouchStart={longPress.handlers.onTouchStart}
        onTouchEnd={longPress.handlers.onTouchEnd}
        onTouchMove={longPress.handlers.onTouchMove}
        onContextMenu={longPress.handlers.onContextMenu}
      >
        {sentLink ? (
          <div className="min-w-0 flex-1">
            <Link to={sentLink} className="block">
              {Content}
            </Link>
            {unsharedFlavor && scheduled.sentMessageId && (
              <UnsharedReferencePrompt
                workspaceId={workspaceId}
                messageId={scheduled.sentMessageId}
                flavor={unsharedFlavor}
                className="mt-1.5"
              />
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={handleTap}
            className="min-w-0 flex-1 text-left focus:outline-none disabled:cursor-default"
            disabled={isCancelled || (!isPending && !isFailed)}
          >
            {Content}
          </button>
        )}

        <div className="flex shrink-0 items-center gap-1 reveal-actions-hover-only">
          <ScheduledActions
            scheduled={scheduled}
            variant="hover-cluster"
            onEdit={onEdit}
            onCancel={onCancel}
            onSendNow={onSendNow}
          />
        </div>
      </div>

      {touchCapable && (
        <ScheduledActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          scheduled={scheduled}
          onEdit={onEdit}
          onSendNow={onSendNow}
          onCancel={onCancel}
        />
      )}
    </>
  )
}
