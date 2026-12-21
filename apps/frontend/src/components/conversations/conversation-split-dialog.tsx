import { useEffect, type ReactNode } from "react"
import { toast } from "sonner"
import { LoaderCircle, Split } from "@/components/icons"
import { Button } from "@/components/ui/button"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
} from "@/components/ui/responsive-dialog"
import { useProposeSplit, useApplySplit } from "@/hooks/use-conversations"
import { RULED_ROWS } from "@/components/ui/ruled-rows"
import { cn } from "@/lib/utils"

export function ConversationSplitDialog({
  workspaceId,
  streamId,
  conversationId,
  open,
  onOpenChange,
}: {
  workspaceId: string
  streamId: string
  conversationId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const propose = useProposeSplit(workspaceId)
  const apply = useApplySplit(workspaceId, streamId)
  const { mutate: mutatePropose, reset: resetPropose } = propose
  const { reset: resetApply } = apply

  useEffect(() => {
    if (open && conversationId) {
      mutatePropose(conversationId)
    } else if (!open) {
      resetPropose()
      resetApply()
    }
  }, [open, conversationId, mutatePropose, resetPropose, resetApply])

  const proposal = propose.data
  const canSplit = !!proposal && proposal.groups.length >= 2

  const handleOpenChange = (next: boolean) => {
    if (!next && apply.isPending) return
    onOpenChange(next)
  }

  const onConfirm = () => {
    if (!proposal || !conversationId || !canSplit) return
    apply.mutate(
      {
        conversationId,
        groups: proposal.groups.map((g) => ({
          title: g.title,
          summary: g.summary ?? undefined,
          messageIds: g.messageIds,
        })),
      },
      {
        onSuccess: () => onOpenChange(false),
        onError: () => toast.error("Couldn't split the conversation"),
      }
    )
  }

  let body: ReactNode
  if (propose.isPending) {
    body = (
      <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />
        Analyzing the conversation…
      </div>
    )
  } else if (propose.isError) {
    body = (
      <div className="flex flex-col items-start gap-3 py-2 text-sm">
        <p className="text-muted-foreground">Couldn&apos;t analyze this conversation.</p>
        <Button variant="outline" onClick={() => conversationId && mutatePropose(conversationId)}>
          Try again
        </Button>
      </div>
    )
  } else if (!canSplit) {
    body = <p className="py-4 text-sm text-muted-foreground">This conversation looks focused — no split suggested.</p>
  } else {
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          The first group stays in this conversation — it takes on that title. The rest become new conversations.
        </p>
        <ul className={cn("max-h-[45vh] overflow-y-auto scrollbar-thin", RULED_ROWS)}>
          {proposal!.groups.map((group, index) => (
            <li key={index} className="py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{group.title}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {index === 0 ? "This conversation" : "New conversation"}
                </span>
              </div>
              {group.summary ? (
                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{group.summary}</p>
              ) : null}
              <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                {group.messageIds.length} {group.messageIds.length === 1 ? "message" : "messages"}
              </p>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={handleOpenChange} disableSnapPoints>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle className="flex items-center gap-2">
            <Split className="h-4 w-4 text-muted-foreground" aria-hidden />
            Split with AI
          </ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Let the model regroup this conversation into smaller topics. Nothing changes until you confirm.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <ResponsiveDialogBody>{body}</ResponsiveDialogBody>

        <ResponsiveDialogFooter>
          <Button size="lg" variant="ghost" onClick={() => handleOpenChange(false)} disabled={apply.isPending}>
            {canSplit ? "Cancel" : "Close"}
          </Button>
          {canSplit ? (
            <Button size="lg" onClick={onConfirm} disabled={apply.isPending}>
              {apply.isPending ? <LoaderCircle className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : null}
              Split into {proposal!.groups.length} conversations
            </Button>
          ) : null}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
