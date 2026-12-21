import { useCallback, useEffect, useRef, useState } from "react"
import { useQuoteReply, type QuoteReplyData } from "@/components/timeline/quote-reply-context"
import { useReplyToBoardPost } from "@/hooks/use-conversations"
import { useIsMobile } from "@/hooks/use-mobile"
import { useScopeDraftPreview } from "@/hooks"
import { CollapsedComposerBar } from "@/components/composer/collapsed-composer-bar"
import { ComposerDisabledNotice, type ComposerDisabledReason } from "@/components/composer/composer-disabled-notice"
import { InlineComposerForm, type InlineComposerSubmit } from "@/components/board/board-inline-composer"
import { useComposePaneOpen } from "@/components/composer/compose-pane"
import { boardReplyDraftKey } from "@/lib/board/draft-keys"
import { subscribeShareHandoffOpener } from "@/stores/composer-handoff-store"
import { cn } from "@/lib/utils"
import type { BoardPost } from "@threahq/types"

interface BoardReplyComposerProps {
  workspaceId: string
  post: BoardPost
  hostStreamType: string | undefined
  lastActiveStreamId: string | null
  openReplySignal?: number
  contextChip?: string
  alwaysDocked?: boolean
  armedReply?: ArmedReply
  disabled?: boolean
  disabledReason?: ComposerDisabledReason
}

export interface ArmedReply {
  draftKey: string
  title: string
  scheduleTarget: { streamId: string; conversationId: string }
  restoreStashedId: string | null
  restoreSignal: number
  onSubmit: (input: InlineComposerSubmit) => Promise<void>
  onCancel: () => void
}

export function BoardReplyComposer(props: BoardReplyComposerProps) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const alwaysDocked = props.alwaysDocked ?? false
  const { disabled, disabledReason } = props

  const replyKey = boardReplyDraftKey(props.post.conversation.id)
  const scopeDraft = useScopeDraftPreview(props.workspaceId, replyKey)
  const restoreStashedId = scopeDraft && !scopeDraft.isCheckedOut ? scopeDraft.draftId : null
  const inPane = useComposePaneOpen(replyKey)
  useEffect(() => {
    if (inPane) setOpen(true)
  }, [inPane])

  const { openReplySignal } = props
  useEffect(() => {
    if (!openReplySignal) return
    setOpen(true)
  }, [openReplySignal])

  const takesHandoff = !open && !alwaysDocked && !(disabled && disabledReason)
  useEffect(() => {
    if (!takesHandoff) return
    return subscribeShareHandoffOpener(props.workspaceId, replyKey, () => setOpen(true))
  }, [takesHandoff, props.workspaceId, replyKey])

  const quoteReplyCtx = useQuoteReply()
  const [pendingQuote, setPendingQuote] = useState<QuoteReplyData | null>(null)
  const onQuoteConsumed = useCallback(() => setPendingQuote(null), [])
  useEffect(() => {
    if (!quoteReplyCtx) return
    return quoteReplyCtx.registerHandler((data) => {
      setPendingQuote(data)
      setOpen(true)
    })
  }, [quoteReplyCtx])

  const refocusOnCollapseRef = useRef<{ quiet: boolean } | null>(null)
  const [quietFocus, setQuietFocus] = useState(false)
  useEffect(() => {
    if (open) return
    const pending = refocusOnCollapseRef.current
    if (!pending) return
    refocusOnCollapseRef.current = null
    setQuietFocus(pending.quiet)
    buttonRef.current?.focus()
  }, [open])
  useEffect(() => {
    if (!quietFocus) return
    const clear = () => setQuietFocus(false)
    window.addEventListener("keydown", clear, { capture: true })
    return () => window.removeEventListener("keydown", clear, { capture: true })
  }, [quietFocus])

  const close = useCallback((opts?: { refocus?: boolean; quiet?: boolean }) => {
    refocusOnCollapseRef.current = opts?.refocus ? { quiet: opts.quiet ?? false } : null
    setOpen(false)
  }, [])

  const noopClose = useCallback(() => {}, [])

  if (disabled && disabledReason) {
    return <ComposerDisabledNotice reason={disabledReason} singleRow />
  }

  if (alwaysDocked) {
    return (
      <BoardReplyComposerForm
        {...props}
        docked
        onClose={noopClose}
        pendingQuote={pendingQuote}
        onQuoteConsumed={onQuoteConsumed}
        restoreStashedId={null}
        autoFocus={false}
        focusSignal={openReplySignal}
      />
    )
  }

  if (!open && !inPane) {
    return (
      <CollapsedComposerBar
        buttonRef={buttonRef}
        className={cn("mt-3", quietFocus && "focus-visible:ring-0 focus-visible:ring-offset-0")}
        draft={scopeDraft}
        placeholder="Write a reply…"
        typeCaptureOpener
        onClick={() => setOpen(true)}
      />
    )
  }

  return (
    <BoardReplyComposerForm
      {...props}
      onClose={close}
      pendingQuote={pendingQuote}
      onQuoteConsumed={onQuoteConsumed}
      restoreStashedId={restoreStashedId}
    />
  )
}

function BoardReplyComposerForm({
  workspaceId,
  post,
  hostStreamType,
  lastActiveStreamId,
  onClose,
  pendingQuote,
  onQuoteConsumed,
  contextChip,
  restoreStashedId,
  autoFocus,
  focusSignal,
  docked,
  armedReply,
}: BoardReplyComposerProps & {
  onClose: (opts?: { refocus?: boolean; quiet?: boolean }) => void
  pendingQuote: QuoteReplyData | null
  onQuoteConsumed: () => void
  restoreStashedId: string | null
  autoFocus?: boolean
  focusSignal?: number
  docked?: boolean
}) {
  const reply = useReplyToBoardPost(workspaceId)
  const isMobile = useIsMobile()
  const rootStreamId = post.conversation.streamId
  const rootReplyKey = boardReplyDraftKey(post.conversation.id)

  const onRootSubmit = useCallback(
    async ({ contentJson, attachmentIds, attachments, enqueue }: InlineComposerSubmit) => {
      await reply.mutateAsync({
        conversation: post.conversation,
        openingMessageId: post.openingMessage?.id ?? null,
        hostStreamType,
        messageCount: post.conversation.messageIds.length,
        lastActiveStreamId,
        contentJson,
        attachmentIds,
        attachments,
        enqueue,
      })
    },
    [reply, post.conversation, post.openingMessage, hostStreamType, lastActiveStreamId]
  )

  const streamId = armedReply ? armedReply.scheduleTarget.streamId : rootStreamId

  return (
    <InlineComposerForm
      workspaceId={workspaceId}
      streamId={streamId}
      memoAnchorStreamId={streamId}
      draftKey={armedReply ? armedReply.draftKey : rootReplyKey}
      placeholder="Write a reply…"
      contextChip={isMobile && contextChip ? `Replying in ${contextChip}` : undefined}
      docked={docked}
      keepOpenAfterSend
      replyTarget={
        armedReply
          ? { title: armedReply.title, moveDraftToKey: rootReplyKey, onCancel: armedReply.onCancel }
          : undefined
      }
      restoreOnSignal={
        armedReply ? { stashId: armedReply.restoreStashedId, signal: armedReply.restoreSignal } : undefined
      }
      pendingQuote={pendingQuote}
      onQuoteConsumed={onQuoteConsumed}
      rejectE2e="Encrypted notes can't be replied to from the board yet — open the note to reply there."
      scheduleTarget={
        armedReply ? armedReply.scheduleTarget : { streamId: rootStreamId, conversationId: post.conversation.id }
      }
      commandConversationId={post.conversation.id}
      restoreStashedIdOnMount={restoreStashedId}
      autoFocus={autoFocus}
      focusSignal={focusSignal}
      onSubmit={armedReply ? armedReply.onSubmit : onRootSubmit}
      onClose={onClose}
    />
  )
}
