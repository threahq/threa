import { useEffect, useRef } from "react"
import { BackIcon, Send, X } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { MessageComposer, type ComposerControlHandle } from "@/components/composer"
import { appendAgentBlockNode, type AgentBlockData } from "@/components/timeline/agent-block-context"
import { useDraftComposer } from "@/hooks/use-draft-composer"
import { useAsideDraftActions, type AsideDraftHandoff } from "@/hooks/use-aside-draft-actions"
import { ASIDE_LABEL } from "./aside-chrome"

interface AsideDraftEditorProps {
  workspaceId: string
  scope: string
  title?: string
  onClose: () => void
  takeover?: boolean
  onSendToComposer: (handoff: AsideDraftHandoff) => Promise<{ delivered: Promise<boolean> } | null>
  pendingAgentBlocks?: AgentBlockData[]
  onPendingAgentBlocksConsumed?: () => void
}

export function AsideDraftEditor({
  workspaceId,
  scope,
  title,
  onClose,
  takeover = false,
  onSendToComposer,
  pendingAgentBlocks,
  onPendingAgentBlocksConsumed,
}: AsideDraftEditorProps) {
  const composer = useDraftComposer({ workspaceId, draftKey: scope, scopeId: scope })
  const controlRef = useRef<ComposerControlHandle | null>(null)
  const { send, leave, busy, canSend } = useAsideDraftActions(composer, {
    onSendToComposer,
    onDone: onClose,
  })

  const { isLoaded, content, handleContentChange } = composer
  useEffect(() => {
    if (!isLoaded || !pendingAgentBlocks || pendingAgentBlocks.length === 0) return
    let next = content
    for (const block of pendingAgentBlocks) next = appendAgentBlockNode(next, block)
    handleContentChange(next)
    onPendingAgentBlocksConsumed?.()
    controlRef.current?.focusAfterQuoteReply()
  }, [isLoaded, content, handleContentChange, pendingAgentBlocks, onPendingAgentBlocksConsumed])

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="aside-draft-editor" data-draft-scope={scope}>
      <div className="flex h-8 shrink-0 items-center gap-2 border-y border-border/70 px-3">
        {takeover && (
          <Button
            variant="ghost"
            size="icon"
            className="-ml-1.5 h-6 w-6 shrink-0 text-muted-foreground"
            aria-label="Back to drafts"
            disabled={busy}
            onClick={() => void leave()}
          >
            <BackIcon className="h-3.5 w-3.5" />
          </Button>
        )}
        <span className={ASIDE_LABEL}>Draft</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{title || "Empty"}</span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 shrink-0 gap-1.5 rounded-control bg-primary/10 px-2.5 text-[11px] font-medium text-primary hover:bg-primary/15 hover:text-primary"
          disabled={!canSend || busy}
          onClick={() => void send()}
        >
          <Send className="h-3 w-3" />
          Send to composer
        </Button>
        {!takeover && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0 text-muted-foreground"
            aria-label="Close draft"
            disabled={busy}
            onClick={() => void leave()}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-2 pb-2 pt-1.5">
        <MessageComposer
          expanded
          className="bg-transparent"
          composerRef={controlRef}
          content={composer.content}
          onContentChange={composer.handleContentChange}
          pendingAttachments={composer.pendingAttachments}
          onRemoveAttachment={composer.handleRemoveAttachment}
          onCancelAttachmentUpload={composer.handleCancelAttachmentUpload}
          workspaceId={workspaceId}
          commandStreamId={null}
          includeStreamCommands={false}
          fileInputRef={composer.fileInputRef}
          onFileSelect={composer.handleFileSelect}
          onFileUpload={composer.uploadFile}
          imageCount={composer.imageCount}
          onSubmit={() => void send()}
          canSubmit={canSend && !busy}
          isSubmitting={busy}
          submitLabel="Send to composer"
          submittingLabel="Sending to composer…"
          placeholder="Write here, then send it to the composer…"
          messageSendMode="cmdEnter"
          scopeId={scope}
          autoFocus
        />
      </div>
    </div>
  )
}
