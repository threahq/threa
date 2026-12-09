import { useCallback, useRef, useState } from "react"
import { toast } from "sonner"
import type { JSONContent } from "@threahq/types"
import type { DraftAttachment } from "@/db"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import type { DraftComposerState } from "./use-draft-composer"

export interface AsideDraftActions {
  send: () => Promise<void>
  leave: () => Promise<void>
  busy: boolean
  canSend: boolean
}

export interface AsideDraftHandoff {
  content: JSONContent[]
  attachments: DraftAttachment[]
}

const DELIVERY_WAIT_MS = 20_000

export function useAsideDraftActions(
  composer: DraftComposerState,
  params: {
    onSendToComposer: (handoff: AsideDraftHandoff) => Promise<{ delivered: Promise<boolean> } | null>
    onDone: () => void
  }
): AsideDraftActions {
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const { onSendToComposer, onDone } = params
  const uploaded = composer.pendingAttachments.filter((attachment) => attachment.status === "uploaded")
  const canSend = (!isEmptyContent(composer.content) || uploaded.length > 0) && !composer.isUploading

  const send = useCallback(async () => {
    if (inFlight.current) return
    const content = composer.content
    const attachments = composer
      .getPendingAttachmentsSnapshot()
      .filter((attachment) => attachment.status === "uploaded")
      .map(({ id, filename, mimeType, sizeBytes }) => ({ id, filename, mimeType, sizeBytes }))
    if (isEmptyContent(content) && attachments.length === 0) return
    if (composer.isUploading) return
    inFlight.current = true
    setBusy(true)
    try {
      await composer.flushDraft()
      const queued = await onSendToComposer({ content: content.content ?? [], attachments })
      if (!queued) {
        toast.error("Couldn't hand this draft to the composer.")
        return
      }
      onDone()
      if (attachments.length === 0) return
      const delivered = await Promise.race([
        queued.delivered,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), DELIVERY_WAIT_MS)),
      ])
      if (delivered) {
        composer.releaseAttachments(attachments.map((attachment) => attachment.id))
      } else {
        toast.error("The composer didn't confirm it has the files; this draft keeps them.")
      }
    } catch {
      toast.error("Couldn't hand this draft to the composer.")
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }, [composer, onSendToComposer, onDone])

  const leave = useCallback(async () => {
    if (inFlight.current) return
    const hasPayload = !isEmptyContent(composer.content) || composer.pendingAttachments.length > 0
    if (hasPayload) {
      const persisted = await composer.flushDraftWithResult().catch(() => false)
      if (!persisted) {
        toast.error("Couldn't save this draft just now — it stays open so nothing is lost.")
        return
      }
    }
    onDone()
  }, [composer, onDone])

  return { send, leave, busy, canSend }
}
