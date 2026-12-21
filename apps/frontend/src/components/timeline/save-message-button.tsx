import { memo, useMemo } from "react"
import { SavedIcon, BookmarkCheck, LoaderCircle } from "@/components/icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { HoverCardContent } from "@/components/ui/hover-card"
import { LazyHoverCard } from "@/components/ui/lazy-overlay"
import { cn } from "@/lib/utils"
import { useSavedForMessage, useSaveMessage, useUpdateSaved, useDeleteSaved } from "@/hooks/use-saved"
import { ReminderPopoverContent } from "./reminder-popover-content"

interface SaveMessageButtonProps {
  workspaceId: string
  messageId: string
  conversationId?: string
}

export const SaveMessageButton = memo(function SaveMessageButton({
  workspaceId,
  messageId,
  conversationId,
}: SaveMessageButtonProps) {
  const saved = useSavedForMessage(workspaceId, messageId)
  const saveMutation = useSaveMessage(workspaceId)
  const updateMutation = useUpdateSaved(workspaceId)
  const deleteMutation = useDeleteSaved(workspaceId)

  const isSaved = !!saved && saved.status === "saved"
  const isPending = saveMutation.isPending || updateMutation.isPending || deleteMutation.isPending

  const Icon = useMemo(() => {
    if (isPending) return LoaderCircle
    if (isSaved) return BookmarkCheck
    return SavedIcon
  }, [isPending, isSaved])

  const handleToggle = () => {
    if (isPending) return
    if (!saved) {
      saveMutation.mutate(
        { messageId, conversationId },
        {
          onError: () => toast.error("Could not save message"),
        }
      )
      return
    }
    if (saved.status !== "saved") {
      saveMutation.mutate(
        { messageId, conversationId },
        {
          onError: () => toast.error("Could not restore saved item"),
        }
      )
      return
    }
    deleteMutation.mutate(saved.id, {
      onError: () => toast.error("Could not remove saved item"),
    })
  }

  return (
    <LazyHoverCard
      openDelay={200}
      closeDelay={120}
      trigger={
        <Button
          variant="outline"
          size="icon"
          className={cn(
            "h-6 w-6 shadow-sm shrink-0",
            isSaved && "border-primary/30 bg-primary/5 text-primary",
            !isSaved && "hover:border-primary/30 text-muted-foreground"
          )}
          aria-label={isSaved ? "Saved" : "Save for later"}
          aria-pressed={isSaved}
          onClick={handleToggle}
        >
          <Icon className={cn("h-3.5 w-3.5", isPending && "animate-spin")} />
        </Button>
      }
    >
      <HoverCardContent align="end" className="w-72 p-0">
        <ReminderPopoverContent
          workspaceId={workspaceId}
          messageId={messageId}
          conversationId={conversationId}
          saved={saved ?? null}
        />
      </HoverCardContent>
    </LazyHoverCard>
  )
})
