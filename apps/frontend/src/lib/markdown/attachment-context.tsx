import { createContext, useContext, useCallback, useMemo, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { collectInlineAttachmentIds, parseMarkdown } from "@threahq/prosemirror"
import { attachmentsApi } from "@/api"
import { downloadAttachment } from "@/lib/image-utils"
import { useMediaGallery } from "@/contexts"
import { documentViewer, isRenderableImageAttachment } from "@/lib/attachment-kind"
import { attachmentPendingState, PENDING_STATE_LABELS } from "@/lib/attachments/pending-state"

interface Attachment {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  processingStatus?: string
  safetyStatus?: string
  uploadStatus?: string
  width?: number
  height?: number
}

type AttachmentPendingState = ReturnType<typeof attachmentPendingState>

function pendingStateOf(attachment: Attachment): AttachmentPendingState {
  return attachmentPendingState(attachment as Parameters<typeof attachmentPendingState>[0])
}

function resolveInlineImages(contentMarkdown: string, attachments: Attachment[]): ReadonlyMap<string, Attachment> {
  const candidates = attachments.filter((a) => isRenderableImageAttachment(a) && !pendingStateOf(a))
  if (candidates.length === 0 || !contentMarkdown.includes("display=inline")) return new Map()
  const inlineIds = new Set(collectInlineAttachmentIds(parseMarkdown(contentMarkdown)))
  return new Map(candidates.filter((a) => inlineIds.has(a.id)).map((a) => [a.id, a]))
}

interface AttachmentContextValue {
  workspaceId: string
  inlineImages: ReadonlyMap<string, Attachment>
  openAttachment: (attachmentId: string, metaKey: boolean) => void
  getAttachmentPendingState: (attachmentId: string) => AttachmentPendingState
  hoveredAttachmentId: string | null
  setHoveredAttachmentId: (id: string | null) => void
}

const AttachmentContext = createContext<AttachmentContextValue | null>(null)

interface AttachmentProviderProps {
  workspaceId: string
  attachments: Attachment[]
  contentMarkdown: string
  children: ReactNode
}

export function AttachmentProvider({ workspaceId, attachments, contentMarkdown, children }: AttachmentProviderProps) {
  const [hoveredAttachmentId, setHoveredAttachmentId] = useState<string | null>(null)
  const { openMedia } = useMediaGallery()

  const inlineImages = useMemo(() => resolveInlineImages(contentMarkdown, attachments), [contentMarkdown, attachments])

  const getAttachmentPendingState = useCallback(
    (attachmentId: string): AttachmentPendingState => {
      const attachment = attachments.find((a) => a.id === attachmentId)
      return attachment ? pendingStateOf(attachment) : null
    },
    [attachments]
  )

  const openAttachment = useCallback(
    async (attachmentId: string, metaKey: boolean) => {
      const attachment = attachments.find((a) => a.id === attachmentId)
      if (!attachment) return

      const pending = pendingStateOf(attachment)
      if (pending) {
        if (pending === "uploading" || pending === "scanning") {
          toast.info(`This file isn't available yet — ${PENDING_STATE_LABELS[pending].toLowerCase()}`)
        } else {
          toast.error(
            pending === "blocked"
              ? "This file was blocked by the malware scan"
              : `This file isn't available yet — ${PENDING_STATE_LABELS[pending].toLowerCase()}`
          )
        }
        return
      }

      const isImage = attachment.mimeType.startsWith("image/")
      const isVideo = !isImage && !!attachment.processingStatus
      const isPlayableVideo =
        isVideo && (attachment.processingStatus === "completed" || attachment.processingStatus === "skipped")
      const isPreviewableDocument = !attachment.processingStatus && documentViewer(attachment) !== null

      try {
        if (metaKey) {
          const url = await attachmentsApi.getDownloadUrl(workspaceId, attachmentId)
          window.open(url, "_blank")
        } else if (isRenderableImageAttachment(attachment) || isPlayableVideo || isPreviewableDocument) {
          openMedia(attachmentId)
        } else {
          await downloadAttachment(workspaceId, attachmentId, attachment.filename)
        }
      } catch (error) {
        console.error("Failed to get attachment URL:", error)
        toast.error("Couldn't open this attachment")
      }
    },
    [workspaceId, attachments, openMedia]
  )

  const value = useMemo(
    () => ({
      workspaceId,
      inlineImages,
      openAttachment,
      getAttachmentPendingState,
      hoveredAttachmentId,
      setHoveredAttachmentId,
    }),
    [workspaceId, inlineImages, openAttachment, getAttachmentPendingState, hoveredAttachmentId]
  )

  return <AttachmentContext.Provider value={value}>{children}</AttachmentContext.Provider>
}

export function useAttachmentContext(): AttachmentContextValue | null {
  return useContext(AttachmentContext)
}
