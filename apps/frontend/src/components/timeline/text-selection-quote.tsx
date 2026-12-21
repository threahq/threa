import { memo, useEffect, useState, useCallback, type RefObject } from "react"
import { createPortal } from "react-dom"
import { useParams } from "react-router-dom"
import { Quote, Share2, type LucideIcon } from "@/components/icons"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { ShareMessageModal } from "@/components/share/share-message-modal"
import type { SharedMessageAttrs } from "@/components/editor/shared-message-extension"
import { useInputMode } from "@/hooks/use-input-mode"
import { resolveQuoteSelection, resolveShareSelection } from "@/lib/quote-selection"
import { rangeText, selectionText } from "@/lib/range-text"
import { getReferenceSource } from "@/stores/reference-source-store"
import { useStreamFromStore } from "@/stores/stream-store"
import { useQuoteReply } from "./quote-reply-context"

interface SelectionInfo {
  text: string
  prefixText: string
  messageId: string
  streamId: string
  authorName: string
  authorId: string
  actorType: string
  rect: DOMRect
}

function getMessageContext(node: Node): { messageId: string; element: HTMLElement } | null {
  const el = node instanceof HTMLElement ? node : node.parentElement
  if (!el) return null
  const messageEl = el.closest<HTMLElement>("[data-message-id]")
  if (!messageEl) return null
  const messageId = messageEl.getAttribute("data-message-id")
  if (!messageId) return null
  return { messageId, element: messageEl }
}

function textBeforeSelection(contentEl: Element, range: Range): string {
  const prefix = contentEl.ownerDocument.createRange()
  prefix.selectNodeContents(contentEl)
  prefix.setEnd(range.startContainer, range.startOffset)
  return rangeText(prefix)
}

function rangeWithinContent(contentEl: Element, range: Range, selectedText: string): Range | null {
  if (!contentEl.contains(range.startContainer)) return null
  if (contentEl.contains(range.endContainer)) return range
  const clamped = range.cloneRange()
  clamped.setEnd(contentEl, contentEl.childNodes.length)
  const visible = (text: string) => text.replace(/\s+/g, "")
  return visible(selectedText) === visible(rangeText(clamped)) ? clamped : null
}

function getAuthorFromDom(messageEl: HTMLElement): { authorName: string; authorId: string; actorType: string } {
  const authorEl =
    messageEl.closest<HTMLElement>("[data-author-name]") ?? messageEl.querySelector<HTMLElement>("[data-author-name]")
  return {
    authorName: authorEl?.getAttribute("data-author-name")?.trim() ?? "Unknown",
    authorId: authorEl?.getAttribute("data-author-id")?.trim() ?? "",
    actorType: authorEl?.getAttribute("data-actor-type")?.trim() ?? "user",
  }
}

function SelectionAction({ label, icon: Icon, onClick }: { label: string; icon: LucideIcon; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="flex h-8 w-9 items-center justify-center rounded-control transition-colors hover:bg-background/15"
          onClick={onClick}
        >
          <Icon className="h-4 w-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

interface TextSelectionQuoteProps {
  streamId: string
  containerRef?: RefObject<HTMLElement | null>
}

export const TextSelectionQuote = memo(function TextSelectionQuote({
  streamId,
  containerRef,
}: TextSelectionQuoteProps) {
  const inputMode = useInputMode()
  const quoteReplyCtx = useQuoteReply()
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [shareRequest, setShareRequest] = useState<{
    attrs: SharedMessageAttrs
    previewMarkdown: string | null
  } | null>(null)
  const selectionStream = useStreamFromStore(workspaceId, selection?.streamId ?? streamId)
  const canShare = workspaceId !== undefined && selectionStream?.e2eEnabled !== true

  const handleSelectionChange = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      setSelection(null)
      return
    }

    const range = sel.getRangeAt(0)

    if (containerRef && !containerRef.current?.contains(range.startContainer)) {
      setSelection(null)
      return
    }

    const text = selectionText(sel, range).trim()
    if (!text) {
      setSelection(null)
      return
    }

    const startCtx = getMessageContext(range.startContainer)
    const contentEl = startCtx?.element.querySelector(".message-content .markdown-content")
    const contentRange = contentEl ? rangeWithinContent(contentEl, range, text) : null
    if (!startCtx || !contentEl || !contentRange) {
      setSelection(null)
      return
    }

    const rect = contentRange.getBoundingClientRect()
    const { authorName, authorId, actorType } = getAuthorFromDom(startCtx.element)
    const messageStreamId = startCtx.element.getAttribute("data-stream-id")?.trim() || streamId

    setSelection({
      text,
      prefixText: textBeforeSelection(contentEl, contentRange),
      messageId: startCtx.messageId,
      streamId: messageStreamId,
      authorName,
      authorId,
      actorType,
      rect,
    })
  }, [streamId, containerRef])

  useEffect(() => {
    if (inputMode !== "mouse") {
      setSelection(null)
      return
    }

    document.addEventListener("selectionchange", handleSelectionChange)
    return () => document.removeEventListener("selectionchange", handleSelectionChange)
  }, [inputMode, handleSelectionChange])

  const handleQuote = useCallback(() => {
    if (!selection || !quoteReplyCtx) return
    const pin = resolveQuoteSelection(getReferenceSource(selection.messageId), {
      text: selection.text,
      prefixText: selection.prefixText,
    })
    quoteReplyCtx.triggerQuoteReply({
      messageId: selection.messageId,
      streamId: selection.streamId,
      authorName: selection.authorName,
      authorId: selection.authorId,
      actorType: selection.actorType,
      ...pin,
    })
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }, [selection, quoteReplyCtx])

  const handleShare = useCallback(() => {
    if (!selection) return
    const pin = resolveShareSelection(getReferenceSource(selection.messageId), {
      text: selection.text,
      prefixText: selection.prefixText,
    })
    setShareRequest({
      attrs: {
        messageId: selection.messageId,
        streamId: selection.streamId,
        authorName: selection.authorName,
        authorId: selection.authorId,
        actorType: selection.actorType,
        version: pin.version,
        range: pin.range,
      },
      previewMarkdown: pin.previewMarkdown,
    })
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }, [selection])

  const toolbar =
    inputMode === "mouse" && selection && quoteReplyCtx
      ? createPortal(
          <TooltipProvider delayDuration={300}>
            <div
              role="toolbar"
              aria-label="Selection actions"
              className="fixed z-50 flex -translate-x-1/2 items-center rounded-control bg-foreground text-background shadow-md animate-in fade-in-0 zoom-in-95"
              style={{ top: selection.rect.top - 36, left: selection.rect.left + selection.rect.width / 2 }}
            >
              <SelectionAction label="Quote" icon={Quote} onClick={handleQuote} />
              {canShare && (
                <>
                  <span aria-hidden="true" className="h-4 w-px bg-background/20" />
                  <SelectionAction label="Share" icon={Share2} onClick={handleShare} />
                </>
              )}
            </div>
          </TooltipProvider>,
          document.body
        )
      : null

  return (
    <>
      {toolbar}
      {shareRequest && workspaceId && (
        <ShareMessageModal
          open
          onOpenChange={(next) => {
            if (!next) setShareRequest(null)
          }}
          workspaceId={workspaceId}
          attrs={shareRequest.attrs}
          previewMarkdown={shareRequest.previewMarkdown}
        />
      )}
    </>
  )
})
