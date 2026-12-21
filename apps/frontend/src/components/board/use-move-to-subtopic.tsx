import { useCallback, useMemo, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { GitBranch, ConversationIcon } from "@/components/icons"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { useReassignConversationMessage } from "@/hooks/use-conversations"
import { useBoardPosts } from "@/stores/board-store"
import type { BranchConversationView } from "@/lib/board/branch-grouping"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { useWorkspaceStreams } from "@/stores/workspace-store"

interface MoveTarget {
  conversationId: string
  title: string
  kind: "main" | "branch"
}

const SETTLING_SIBLING_TARGET_CAP = 8

export function useMoveToSubtopic(params: {
  workspaceId: string
  conversation: { id: string; streamId: string; topicSummary: string | null }
  branchesByForkMessageId: Map<string, BranchConversationView[]>
  hasSettlingRows?: boolean
}): {
  moveHandlerFor: (messageId: string, currentConversationId: string, settling?: boolean) => (() => void) | undefined
  moveDialog: ReactNode
} {
  const { workspaceId, conversation, branchesByForkMessageId, hasSettlingRows = false } = params
  const [pendingMove, setPendingMove] = useState<{
    messageId: string
    currentConversationId: string
    settling: boolean
  } | null>(null)
  const reassign = useReassignConversationMessage(workspaceId, conversation.streamId)
  const streams = useWorkspaceStreams(workspaceId)
  const titleFor = useCallback(
    (item: { streamId: string; topicSummary: string | null }) =>
      effectiveConversationTitle(
        item,
        streams.find((stream) => stream.id === item.streamId)
      ),
    [streams]
  )

  const branches = useMemo(() => {
    const out: BranchConversationView[] = []
    const walk = (list: BranchConversationView[]) => {
      for (const branch of list) {
        if (!branch.pending) out.push(branch)
        walk(branch.children)
      }
    }
    walk([...branchesByForkMessageId.values()].flat())
    return out
  }, [branchesByForkMessageId])

  const boardPosts = useBoardPosts(workspaceId, { enabled: hasSettlingRows })
  const siblings = useMemo(() => {
    if (!boardPosts) return []
    return boardPosts
      .filter(
        (post) =>
          post.conversation.streamId === conversation.streamId &&
          post.conversation.id !== conversation.id &&
          post._status !== "pending" &&
          post.conversation.messageIds.length > 0
      )
      .sort((a, b) => b._lastActivityMs - a._lastActivityMs)
      .slice(0, SETTLING_SIBLING_TARGET_CAP)
      .map((post) => ({
        conversationId: post.conversation.id,
        title: titleFor(post.conversation) ?? "Untitled topic",
        kind: "main" as const,
      }))
  }, [boardPosts, conversation.streamId, conversation.id, titleFor])

  const targetsFor = useCallback(
    (currentConversationId: string, settling = false): MoveTarget[] => {
      const targets: MoveTarget[] = [
        ...(currentConversationId !== conversation.id
          ? [
              {
                conversationId: conversation.id,
                title: titleFor(conversation) ?? "Main topic",
                kind: "main" as const,
              },
            ]
          : []),
        ...branches
          .filter((b) => b.conversationId !== currentConversationId)
          .map((b) => ({ conversationId: b.conversationId, title: b.title, kind: "branch" as const })),
      ]
      if (!settling) return targets
      const seen = new Set([currentConversationId, ...targets.map((t) => t.conversationId)])
      return [...targets, ...siblings.filter((s) => !seen.has(s.conversationId))]
    },
    [conversation, branches, siblings, titleFor]
  )

  const moveHandlerFor = useCallback(
    (messageId: string, currentConversationId: string, settling = false): (() => void) | undefined => {
      if (targetsFor(currentConversationId, settling).length === 0) return undefined
      return () => {
        if (reassign.isPending) return
        setPendingMove({ messageId, currentConversationId, settling })
      }
    },
    [targetsFor, reassign.isPending]
  )

  const selectTarget = useCallback(
    (target: MoveTarget) => {
      if (!pendingMove || reassign.isPending) return
      reassign.mutate(
        { messageId: pendingMove.messageId, toConversationId: target.conversationId },
        { onError: () => toast.error("Couldn't move the message. Please try again.") }
      )
      setPendingMove(null)
    },
    [pendingMove, reassign]
  )

  const targets = pendingMove ? targetsFor(pendingMove.currentConversationId, pendingMove.settling) : []

  const moveDialog = (
    <Dialog open={pendingMove !== null} onOpenChange={(open) => !open && setPendingMove(null)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{pendingMove?.settling ? "Move to another topic" : "Move to sub-topic"}</DialogTitle>
          <DialogDescription>
            {pendingMove?.settling
              ? "Re-file this message into the topic it belongs to. The message stays where it was posted."
              : "Re-file this message into another topic of this conversation. The message stays where it was posted."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[50dvh] flex-col gap-1 overflow-y-auto">
          {targets.map((target) => (
            <button
              key={target.conversationId}
              type="button"
              onClick={() => selectTarget(target)}
              className="flex min-h-11 items-center gap-2 rounded-control px-3 py-2 text-left text-sm transition-colors hover:bg-accent"
            >
              {target.kind === "main" ? (
                <ConversationIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate">{target.title}</span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )

  return { moveHandlerFor, moveDialog }
}
