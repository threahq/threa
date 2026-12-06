import { useState } from "react"
import { Link } from "react-router-dom"
import { Archive, Bell, Check, CircleAlert, Pencil, Trash2, Undo2 } from "lucide-react"
import {
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  ENCRYPTED_MESSAGE_PREVIEW_LABEL,
  type SavedMessageView,
  type SavedStatus,
} from "@threahq/types"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { buildConversationPanelPath } from "@/lib/stream-links"
import { stripMarkdownToInline } from "@/lib/markdown"
import { useStreamName } from "@/hooks/use-stream-name"
import { useInputMode } from "@/hooks/use-input-mode"
import { RelativeTime } from "@/components/relative-time"
import { EmojiText } from "@/components/workspace-emoji"
import { ReminderPopoverContent } from "@/components/timeline/reminder-popover-content"
import { ReminderPickerSheet } from "@/components/timeline/reminder-picker-sheet"
import { ReminderBadge } from "./reminder-badge"
import { SavedEditDialog } from "./saved-edit-dialog"

interface SavedItemProps {
  saved: SavedMessageView
  workspaceId: string
  onMarkDone?: () => void
  onArchive?: () => void
  onRestore?: () => void
  onDelete?: () => void
}

export function SavedItem({ saved, workspaceId, onMarkDone, onArchive, onRestore, onDelete }: SavedItemProps) {
  const isStandalone = saved.messageId === null
  const isUnavailable = saved.unavailableReason !== null
  const linkable = !isUnavailable && saved.message !== null
  // A message saved from a conversation reopens in the conversation panel;
  // stream-origin saves keep the stream permalink.
  const href = saved.conversationId
    ? buildConversationPanelPath(workspaceId, saved.conversationId, saved.messageId ?? undefined)
    : `/w/${workspaceId}/s/${saved.streamId}?m=${saved.messageId}`
  const previewText = resolveSavedPreview(saved)
  // The backend snapshot's `streamName` is null for DMs (viewer-specific names
  // aren't persisted on the stream row), so resolve from the workspace caches.
  // The persisted snapshot is the last-resort fallback for rows whose stream
  // is no longer cached (lost access). Standalone rows have no stream — the
  // hook still runs (unconditional per rules-of-hooks) but the label is unused.
  const streamLabel = useStreamName(workspaceId, saved.streamId ?? "") ?? saved.message?.streamName ?? "Unknown"

  // Row-as-link: the content area navigates to the message when clicked.
  // Action buttons are siblings (not nested inside the Link) so their clicks
  // don't bubble into navigation. Standalone to-dos have nowhere to navigate;
  // their own title is the main line where message rows show the stream
  // eyebrow + live message preview.
  const Content = (
    <>
      {isStandalone ? (
        <div className="flex items-baseline gap-1.5 text-sm">
          <span className="font-medium truncate">
            <EmojiText>{saved.title ?? ""}</EmojiText>
          </span>
        </div>
      ) : (
        <>
          <div className="flex items-baseline gap-1.5 text-sm">
            <span className="text-muted-foreground">Saved from</span>
            <span className="font-medium truncate">{streamLabel}</span>
            {isUnavailable && (
              <span
                className="ml-1 inline-flex items-center gap-1 rounded px-1.5 py-px text-[10px] font-medium uppercase tracking-wide bg-muted text-muted-foreground"
                title={saved.unavailableReason === "deleted" ? "Original message was deleted" : "Access lost"}
              >
                <CircleAlert className="h-3 w-3" />
                {saved.unavailableReason === "deleted" ? "deleted" : "no access"}
              </span>
            )}
          </div>

          <p className={cn("mt-0.5 text-xs text-muted-foreground truncate", isUnavailable && "italic")}>
            <EmojiText>{previewText}</EmojiText>
          </p>
        </>
      )}

      {saved.note && (
        <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
          <EmojiText>{saved.note}</EmojiText>
        </p>
      )}

      <div className="mt-1 flex items-center gap-3">
        <RelativeTime
          date={saved.status === "saved" ? saved.savedAt : saved.statusChangedAt}
          className="text-xs text-muted-foreground/60"
        />
        <ReminderBadge remindAt={saved.remindAt} reminderSentAt={saved.reminderSentAt} />
      </div>
    </>
  )

  return (
    <div
      className={cn(
        "group reveal-host flex items-start gap-3 px-4 py-3 hover:bg-muted/40 border-b border-border/50",
        isUnavailable && "opacity-75"
      )}
    >
      {linkable ? (
        <Link to={href} className="flex-1 min-w-0">
          {Content}
        </Link>
      ) : (
        <div className="flex-1 min-w-0" aria-disabled>
          {Content}
        </div>
      )}

      <SavedRowActions
        workspaceId={workspaceId}
        saved={saved}
        onMarkDone={onMarkDone}
        onArchive={onArchive}
        onRestore={onRestore}
        onDelete={onDelete}
      />
    </div>
  )
}

interface SavedRowActionsProps {
  workspaceId: string
  saved: SavedMessageView
  onMarkDone?: () => void
  onArchive?: () => void
  onRestore?: () => void
  onDelete?: () => void
}

/**
 * Actions are always visible on touch (no hover affordance) and hover-reveal
 * on fine-pointer devices. Reminder changes are routed through the shared
 * `ReminderPopoverContent` so behaviour matches the message-level bookmark
 * button.
 */
function SavedRowActions({ workspaceId, saved, onMarkDone, onArchive, onRestore, onDelete }: SavedRowActionsProps) {
  const status = saved.status as SavedStatus
  const isTouch = useInputMode() === "touch"
  const [sheetOpen, setSheetOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)

  return (
    <div className={cn("flex items-center gap-1 shrink-0", "reveal-actions")}>
      {status === "saved" &&
        // Touch gets the same bottom-sheet picker as the message-level "Set
        // reminder" flow; fine-pointer keeps the hover/click popover. Either way
        // the underlying mutation hooks and presets are shared.
        (isTouch ? (
          <>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              title="Set reminder"
              onClick={() => setSheetOpen(true)}
            >
              <Bell className="h-3.5 w-3.5" />
            </Button>
            <ReminderPickerSheet
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              workspaceId={workspaceId}
              messageId={saved.messageId}
              saved={saved}
            />
          </>
        ) : (
          <Popover>
            <PopoverTrigger asChild>
              <Button size="icon" variant="ghost" className="h-7 w-7" title="Set reminder">
                <Bell className="h-3.5 w-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-0">
              <ReminderPopoverContent workspaceId={workspaceId} messageId={saved.messageId} saved={saved} />
            </PopoverContent>
          </Popover>
        ))}
      {status === "saved" && (
        <>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            title={saved.messageId === null ? "Edit to-do" : "Edit note"}
            onClick={() => setEditOpen(true)}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          {/* Mounted lazily — rows render in lists of 50 and the dialog's
              mutation hooks need the services context only once opened. */}
          {editOpen && (
            <SavedEditDialog open={editOpen} onOpenChange={setEditOpen} workspaceId={workspaceId} saved={saved} />
          )}
        </>
      )}
      {status === "saved" && onMarkDone && (
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onMarkDone} title="Mark done">
          <Check className="h-3.5 w-3.5" />
        </Button>
      )}
      {status === "saved" && onArchive && (
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onArchive} title="Archive">
          <Archive className="h-3.5 w-3.5" />
        </Button>
      )}
      {status !== "saved" && onRestore && (
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onRestore} title="Restore to saved">
          <Undo2 className="h-3.5 w-3.5" />
        </Button>
      )}
      {onDelete && (
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 text-muted-foreground hover:text-destructive"
          onClick={onDelete}
          title="Remove saved item"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  )
}

/**
 * Single-line plain-text preview of a saved item's source message, including
 * the deleted / access-lost / encrypted fallbacks. Shared with
 * `SavedEditDialog`'s message context block so the two surfaces can't drift.
 */
export function resolveSavedPreview(saved: SavedMessageView): string {
  if (saved.message) {
    // E2E messages store a zero-width placeholder on the wire and ship no
    // ciphertext to the Saved surface, so there's nothing to decrypt here —
    // render the same "Encrypted message" treatment the sidebar uses (E2EE-16)
    // rather than a blank/invisible preview.
    if (saved.message.contentMarkdown === E2E_PLACEHOLDER_CONTENT_MARKDOWN) return ENCRYPTED_MESSAGE_PREVIEW_LABEL
    return stripMarkdownToInline(saved.message.contentMarkdown)
  }
  if (saved.unavailableReason === "deleted") return "Original message was deleted"
  return "You no longer have access to this message"
}
