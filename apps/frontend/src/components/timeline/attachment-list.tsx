import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { Download, FileText, File, Loader2, Pause, Play, Globe, RotateCcw, ShieldAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { pickFileToResume, RESUME_TOOLTIP } from "./resume-upload"
import { PillProgressBar } from "@/components/composer/attachment-pill"
import { attachmentPendingState, PENDING_STATE_LABELS } from "@/lib/attachments/pending-state"
import { MediaGallery, type GalleryItem } from "@/components/image-gallery"
import { useGalleryAttachmentUrls, type GalleryUrlKind } from "@/components/gallery/use-gallery-attachment-urls"
import { Skeleton } from "@/components/ui/skeleton"
import { attachmentContentUrl } from "@/api"
import { cn } from "@/lib/utils"
import { downloadAttachment } from "@/lib/image-utils"
import { formatFileSize } from "@/lib/file-size"
import { useAttachmentContext } from "@/lib/markdown/attachment-context"
import { useMediaGallery } from "@/contexts"
import { ThumbnailImg, imageTileStyle, useImageLongPressDrawer, useThumbnailLoadState } from "./attachment-thumbnail"
import { documentViewer, isHtmlAttachment, isImageAttachment, isRenderableImageAttachment } from "@/lib/attachment-kind"
import { isAudioAttachment, type AttachmentSummary } from "@threahq/types"
import { AudioPlayer, playableAudioVariant } from "@/components/media-player/audio-player"
import {
  subscribeUploads,
  getUploadsVersion,
  getUploadJobByAttachmentId,
  retryUpload,
  canRetryUpload,
} from "@/lib/uploads/upload-manager"

interface AttachmentListProps {
  attachments: AttachmentSummary[]
  additionalGalleryItems?: GalleryItem[]
  workspaceId: string
  className?: string
  /** Defer image URL hydration until coordinated reveal completes */
  deferHydration?: boolean
  /**
   * Hands the gallery to an `AttachmentGalleryHost` above this list instead of drawing it here. Only a message row's
   * own list takes it; a list nested in the body (a shared message card) keeps its own gallery.
   */
  galleryHost?: SetHostedGallery | null
}

interface AttachmentItemProps {
  attachment: AttachmentSummary
  workspaceId: string
  onImageClick?: (attachmentId: string) => void
  isHighlighted?: boolean
  deferHydration?: boolean
}

interface VideoAttachmentItemProps {
  attachment: AttachmentSummary
  workspaceId: string
  onVideoClick?: (attachmentId: string) => void
  isHighlighted?: boolean
  deferHydration?: boolean
}

function getFileIcon(mimeType: string) {
  if (mimeType.startsWith("text/") || mimeType === "application/pdf") {
    return FileText
  }
  return File
}

function ImageAttachment({
  attachment,
  workspaceId,
  onImageClick,
  isHighlighted,
  deferHydration = false,
  single,
}: AttachmentItemProps & { single: boolean }) {
  // Deterministic content URL — no presign round trip before the <img> has a
  // src, and the browser HTTP cache keys on it across sessions, so a warm
  // open paints from disk cache without re-downloading.
  const thumbnailUrl = deferHydration
    ? null
    : attachmentContentUrl(workspaceId, attachment.id, { variant: "thumbnail" })
  const load = useThumbnailLoadState()
  const longPress = useImageLongPressDrawer({
    workspaceId,
    attachmentId: attachment.id,
    filename: attachment.filename,
    enabled: !!thumbnailUrl,
  })

  // The box is interactable as soon as it mounts — the gallery fetches the
  // full-resolution image itself, so opening it never depends on the inline
  // thumbnail finishing.
  const handleClick = useCallback(() => {
    onImageClick?.(attachment.id)
  }, [onImageClick, attachment.id])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget) return
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        handleClick()
      }
    },
    [handleClick]
  )

  if (load.error) {
    return (
      <button
        type="button"
        onClick={load.retryLoad}
        className="rounded-lg border bg-muted/50 p-2 text-xs text-muted-foreground hover:border-primary"
      >
        Failed to load image — tap to retry
      </button>
    )
  }

  return (
    <>
      <div
        role="button"
        aria-label={attachment.filename}
        tabIndex={0}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        data-highlighted={isHighlighted || undefined}
        {...longPress.handlers}
        style={imageTileStyle(attachment.width, attachment.height, single)}
        className={cn(
          "group/image relative overflow-hidden rounded-lg border bg-muted/30 transition-all cursor-pointer",
          "hover:border-primary hover:shadow-sm",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
          isHighlighted && "ring-2 ring-primary border-primary shadow-sm",
          longPress.isPressed && "opacity-70 transition-opacity duration-100"
        )}
      >
        {!load.decoded && <Skeleton className="absolute inset-0 rounded-none" />}
        {thumbnailUrl && (
          <ThumbnailImg
            src={thumbnailUrl}
            alt={attachment.filename}
            load={load}
            className={single ? "object-scale-down" : undefined}
          />
        )}
      </div>
      {longPress.drawer}
    </>
  )
}

function VideoThumbnailContent({
  isProcessing,
  isLoading,
  error,
  thumbnailUrl,
  filename,
  onThumbnailError,
}: {
  isProcessing: boolean
  isLoading: boolean
  error: boolean
  thumbnailUrl: string | null
  filename: string
  onThumbnailError?: () => void
}) {
  if (isProcessing) {
    return (
      <div className="flex h-32 w-48 items-center justify-center">
        <div className="flex flex-col items-center gap-1.5">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          <span className="text-xs text-muted-foreground">Processing...</span>
        </div>
      </div>
    )
  }
  if (isLoading || error) {
    return (
      <div className="flex h-32 w-48 items-center justify-center bg-gradient-to-br from-muted/60 to-muted">
        {error ? (
          <div className="h-10 w-10 rounded-full bg-foreground/10 backdrop-blur-sm flex items-center justify-center">
            <Play className="h-5 w-5 text-muted-foreground ml-0.5" fill="currentColor" />
          </div>
        ) : (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        )}
      </div>
    )
  }
  return (
    <div className="relative">
      <img
        src={thumbnailUrl!}
        alt={filename}
        className="h-32 w-auto max-w-xs object-cover"
        loading="lazy"
        onError={onThumbnailError}
      />
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="h-10 w-10 rounded-full bg-black/60 flex items-center justify-center">
          <Play className="h-5 w-5 text-white ml-0.5" fill="white" />
        </div>
      </div>
    </div>
  )
}

function VideoAttachment({
  attachment,
  workspaceId,
  onVideoClick,
  isHighlighted,
  deferHydration = false,
}: VideoAttachmentItemProps) {
  const [error, setError] = useState(false)

  const isProcessing = attachment.processingStatus === "pending" || attachment.processingStatus === "processing"
  const isFailed = attachment.processingStatus === "failed"
  const isSkipped = attachment.processingStatus === "skipped"

  // Deterministic content URL (see ImageAttachment). Skipped transcodes have
  // no thumbnail object — the variant would fall through to raw video bytes,
  // which an <img> can't render, so they keep a null src.
  const thumbnailUrl =
    deferHydration || isProcessing || isFailed || isSkipped
      ? null
      : attachmentContentUrl(workspaceId, attachment.id, { variant: "thumbnail" })
  const isLoading = deferHydration

  const handleClick = useCallback(() => {
    if (!isProcessing && !isFailed) {
      onVideoClick?.(attachment.id)
    }
  }, [isProcessing, isFailed, onVideoClick, attachment.id])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget) return
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        handleClick()
      }
    },
    [handleClick]
  )

  // Failed videos render as file download buttons
  if (isFailed) {
    return <FileAttachment attachment={attachment} workspaceId={workspaceId} isHighlighted={isHighlighted} />
  }

  return (
    <div
      role="button"
      aria-label={attachment.filename}
      tabIndex={isProcessing || isLoading ? -1 : 0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      data-highlighted={isHighlighted || undefined}
      className={cn(
        "group/video relative overflow-hidden rounded-lg border bg-muted/30 transition-all",
        !isProcessing && "cursor-pointer hover:border-primary hover:shadow-sm",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        isProcessing && "cursor-wait",
        isHighlighted && "ring-2 ring-primary border-primary shadow-sm"
      )}
    >
      <VideoThumbnailContent
        isProcessing={isProcessing}
        isLoading={isLoading}
        error={error}
        thumbnailUrl={thumbnailUrl}
        filename={attachment.filename}
        onThumbnailError={() => setError(true)}
      />
    </div>
  )
}

function OpenableFileChip({
  attachment,
  isHighlighted,
  icon: Icon,
  onOpen,
}: {
  attachment: AttachmentSummary
  isHighlighted?: boolean
  icon: typeof FileText
  onOpen: (attachmentId: string) => void
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      className={cn("h-8 gap-2 text-xs", isHighlighted && "ring-2 ring-primary border-primary shadow-sm")}
      onClick={() => onOpen(attachment.id)}
    >
      <Icon className="h-3.5 w-3.5" />
      <span className="max-w-[150px] truncate">{attachment.filename}</span>
      <span className="text-muted-foreground">{formatFileSize(attachment.sizeBytes)}</span>
    </Button>
  )
}

export { attachmentPendingState }

export interface PendingChipInfo {
  attachment: AttachmentSummary
  state: "uploading" | "scanning" | "failed" | "blocked" | "paused"
  /** Bytes fraction when this device owns the transfer (the sender's tab). */
  progress?: number
  /** True when this device still holds the bytes and can restart the upload. */
  canRetry: boolean
}

/**
 * Live upload jobs on THIS device (the sender's tab) override the summary:
 * they carry real progress and settle instantly on completion, ahead of the
 * socket patch. Other viewers rely on the summary state alone. Shared by the
 * plaintext and E2E attachment lists. Callers must subscribe to
 * `subscribeUploads` for live job updates.
 */
export function resolveUploadChip(a: AttachmentSummary): PendingChipInfo | null {
  const job = getUploadJobByAttachmentId(a.id)
  if (job) {
    if (job.status === "error") return { attachment: a, state: "failed", canRetry: canRetryUpload(job) }
    if (job.status === "needs_file") return { attachment: a, state: "paused", canRetry: false }
    if (job.status === "uploaded") return null // settled locally; render normally
    return { attachment: a, state: "uploading", progress: job.progress, canRetry: false }
  }
  const state = attachmentPendingState(a)
  return state ? { attachment: a, state, canRetry: false } : null
}

/**
 * Inert status chip for a not-yet-downloadable attachment. Excluded from every
 * interactive partition — its bytes may not exist, so previews/downloads would
 * 404 or be rejected server-side with no explanation. A failed upload whose
 * bytes are still on this device offers an in-place retry.
 */
export function PendingAttachmentChip({ attachment, state, progress, canRetry }: PendingChipInfo) {
  // max-w-full + a shrinkable filename keep the chip inside its column on
  // phones — a fixed-width name next to a long status string overflows the
  // viewport and clips the actionable part (INV-21). The filename gives way
  // first; the status text truncates only after the name has collapsed.
  if (state === "failed" && canRetry) {
    return (
      <Button
        variant="outline"
        size="sm"
        className="h-8 max-w-full gap-2 text-xs"
        onClick={() => retryUpload(attachment.id)}
        aria-label={`Upload failed — retry ${attachment.filename}`}
      >
        <RotateCcw className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
        <span className="shrink-0 text-destructive">Retry</span>
      </Button>
    )
  }
  if (state === "paused") {
    return (
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-8 max-w-full gap-2 text-xs"
              onClick={() => pickFileToResume(attachment.id, attachment.filename)}
              aria-label={`Resume upload of ${attachment.filename}`}
            >
              <Pause className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
              <span className="min-w-0 truncate text-muted-foreground">{PENDING_STATE_LABELS.paused}</span>
              <span className="shrink-0 text-primary">Resume</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">{RESUME_TOOLTIP}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )
  }
  const ICONS = { uploading: Loader2, scanning: Loader2, failed: File, blocked: ShieldAlert }
  const Icon = ICONS[state]
  const showProgress = state === "uploading" && typeof progress === "number" && progress < 1
  return (
    <Button variant="outline" size="sm" className="relative h-8 max-w-full gap-2 overflow-hidden text-xs" disabled>
      <Icon className={cn("h-3.5 w-3.5 shrink-0", (state === "uploading" || state === "scanning") && "animate-spin")} />
      <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
      <span
        className={cn(
          "min-w-0 truncate",
          state === "failed" || state === "blocked" ? "text-destructive" : "text-muted-foreground"
        )}
      >
        {PENDING_STATE_LABELS[state]}
      </span>
      {showProgress && <PillProgressBar progress={progress} label={attachment.filename} />}
    </Button>
  )
}

/**
 * In-flight image upload rendered with the settled tile's `imageTileStyle` box,
 * so the uploading→settled transition swaps content in place (INV-21). A
 * reservation carries no dimensions, so the box still resizes when the
 * thumbnail worker reports them.
 */
function PendingImagePlaceholder({ attachment, state, progress, single }: PendingChipInfo & { single: boolean }) {
  return (
    <div
      className="relative flex items-center justify-center overflow-hidden rounded-lg border bg-muted/40"
      style={imageTileStyle(attachment.width, attachment.height, single)}
    >
      <div className="flex flex-col items-center gap-1 px-2 text-center">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        <span className="text-[11px] text-muted-foreground">{state === "scanning" ? "Scanning…" : "Uploading…"}</span>
      </div>
      {state === "uploading" && typeof progress === "number" && progress < 1 && (
        <PillProgressBar progress={progress} label={attachment.filename} />
      )}
    </div>
  )
}

function FileAttachment({ attachment, workspaceId, isHighlighted }: AttachmentItemProps) {
  const [isDownloading, setIsDownloading] = useState(false)
  const Icon = getFileIcon(attachment.mimeType)

  const handleDownload = useCallback(async () => {
    setIsDownloading(true)
    try {
      await downloadAttachment(workspaceId, attachment.id, attachment.filename)
    } finally {
      setIsDownloading(false)
    }
  }, [workspaceId, attachment])

  return (
    <Button
      variant="outline"
      size="sm"
      className={cn("h-8 gap-2 text-xs", isHighlighted && "ring-2 ring-primary border-primary shadow-sm")}
      onClick={handleDownload}
      disabled={isDownloading}
    >
      {isDownloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
      <span className="max-w-[150px] truncate">{attachment.filename}</span>
      <span className="text-muted-foreground">{formatFileSize(attachment.sizeBytes)}</span>
      <Download className="h-3 w-3 opacity-50" />
    </Button>
  )
}

function audioContentUrl(workspaceId: string, attachment: AttachmentSummary): string {
  return attachmentContentUrl(workspaceId, attachment.id, { variant: playableAudioVariant(attachment.audio?.status) })
}

function AudioAttachment({
  attachment,
  workspaceId,
  isHighlighted,
  onOpen,
}: AttachmentItemProps & { onOpen: (attachmentId: string) => void }) {
  const download = (variant: "raw" | "processed") =>
    downloadAttachment(workspaceId, attachment.id, attachment.filename, variant)
  return (
    <AudioPlayer
      trackKey={attachment.id}
      filename={attachment.filename}
      sizeBytes={attachment.sizeBytes}
      audio={attachment.audio}
      resolveSrc={() => audioContentUrl(workspaceId, attachment)}
      onDownload={() => download("raw")}
      onDownloadProcessed={attachment.audio?.normalized ? () => download("processed") : undefined}
      onExpand={() => onOpen(attachment.id)}
      isHighlighted={isHighlighted}
    />
  )
}

/**
 * Whether this attachment is one the gallery below can actually open — the same
 * classification the lists in {@link AttachmentList} are built from. Collapsed
 * surfaces (the board ledger row) ask before writing a `?media=` param, so a
 * non-previewable file falls to the expanded list's download chip instead of
 * leaving a dead param behind. A video only enters `galleryItems` once its
 * transcode is terminal-and-playable, so a still-processing one answers false.
 */
export function isGalleryPreviewableAttachment(a: AttachmentSummary): boolean {
  if (isImageAttachment(a)) return isRenderableImageAttachment(a)
  if (a.processingStatus) return a.processingStatus === "completed" || a.processingStatus === "skipped"
  return documentViewer(a) !== null
}

export function AttachmentList({
  attachments,
  workspaceId,
  className,
  deferHydration = false,
  additionalGalleryItems = NO_GALLERY_ITEMS,
  galleryHost,
}: AttachmentListProps) {
  const attachmentContext = useAttachmentContext()
  const inlineImages = attachmentContext?.inlineImages
  const hoveredAttachmentId = attachmentContext?.hoveredAttachmentId ?? null
  const { openMedia } = useMediaGallery()

  useSyncExternalStore(subscribeUploads, getUploadsVersion, getUploadsVersion)
  const pendingUploads = useMemo(
    () =>
      (attachments ?? []).flatMap((a): PendingChipInfo[] => {
        const chip = resolveUploadChip(a)
        return chip ? [chip] : []
      }),
    // getUploadsVersion() is intentionally a dependency: local jobs progress
    // while `attachments` stays referentially stable.
    [attachments, getUploadsVersion()]
  )
  // In-flight IMAGES render as an image-sized placeholder inside the image
  // row (same slot the settled thumbnail will occupy), so the settle swaps a
  // box's content instead of a small chip vanishing up top while a 128px
  // image pops in below (INV-21). Terminal states (failed/blocked) and
  // non-image files keep the compact chip — their settled form is chip-sized
  // anyway, and failed/blocked need the actionable/warning treatment.
  const pendingImagePlaceholders = useMemo(
    () =>
      pendingUploads.filter(
        (p) => (p.state === "uploading" || p.state === "scanning") && isRenderableImageAttachment(p.attachment)
      ),
    [pendingUploads]
  )
  const pendingUploadChips = useMemo(() => {
    const placeholderIds = new Set(pendingImagePlaceholders.map((p) => p.attachment.id))
    return pendingUploads.filter((p) => !placeholderIds.has(p.attachment.id))
  }, [pendingUploads, pendingImagePlaceholders])
  const settledAttachments = useMemo(() => {
    const pendingIds = new Set(pendingUploads.map((p) => p.attachment.id))
    return (attachments ?? []).filter((a) => !pendingIds.has(a.id))
  }, [attachments, pendingUploads])

  const imageAttachments = useMemo(() => settledAttachments.filter(isRenderableImageAttachment), [settledAttachments])
  // The message body renders inline images in place; the gallery below still
  // owns them, so only their strip tiles drop.
  const visibleImages = useMemo(
    () => imageAttachments.filter((a) => !inlineImages?.has(a.id)),
    [imageAttachments, inlineImages]
  )
  // Use processingStatus as the video discriminator — the backend sets it for
  // all video attachments, including application/octet-stream files with video
  // extensions that wouldn't match a pure mimeType.startsWith("video/") check.
  const videoAttachments = useMemo(
    () =>
      settledAttachments.filter(
        (a) => !a.mimeType.startsWith("image/") && a.processingStatus && a.processingStatus !== "failed"
      ),
    [settledAttachments]
  )
  const failedVideoAttachments = useMemo(
    () => settledAttachments.filter((a) => !a.mimeType.startsWith("image/") && a.processingStatus === "failed"),
    [settledAttachments]
  )
  const documentAttachments = useMemo(
    () => settledAttachments.filter((a) => !a.processingStatus && documentViewer(a) !== null),
    [settledAttachments]
  )
  const markdownAttachments = useMemo(
    () => documentAttachments.filter((a) => documentViewer(a) === "markdown"),
    [documentAttachments]
  )
  const htmlAttachments = useMemo(
    () => documentAttachments.filter((a) => documentViewer(a) === "html"),
    [documentAttachments]
  )
  const pdfAttachments = useMemo(
    () => documentAttachments.filter((a) => documentViewer(a) === "pdf"),
    [documentAttachments]
  )
  const textAttachments = useMemo(
    () => documentAttachments.filter((a) => documentViewer(a) === "text"),
    [documentAttachments]
  )
  const audioAttachments = useMemo(
    () => settledAttachments.filter((a) => !a.processingStatus && isAudioAttachment(a.mimeType, a.filename)),
    [settledAttachments]
  )
  const fileAttachments = useMemo(
    () =>
      settledAttachments.filter(
        (a) =>
          !isRenderableImageAttachment(a) &&
          (isImageAttachment(a) || !a.processingStatus) &&
          !isAudioAttachment(a.mimeType, a.filename) &&
          documentViewer(a) === null
      ),
    [settledAttachments]
  )

  const gallery = useMemo<AttachmentGalleryProps>(
    () => ({
      workspaceId,
      images: imageAttachments,
      videos: videoAttachments,
      audio: audioAttachments,
      markdown: markdownAttachments,
      html: htmlAttachments,
      pdfs: pdfAttachments,
      texts: textAttachments,
      additionalGalleryItems,
    }),
    [
      workspaceId,
      imageAttachments,
      videoAttachments,
      audioAttachments,
      markdownAttachments,
      htmlAttachments,
      pdfAttachments,
      textAttachments,
      additionalGalleryItems,
    ]
  )
  useLayoutEffect(() => {
    if (!galleryHost) return
    galleryHost(gallery)
    return () => galleryHost(null)
  }, [galleryHost, gallery])

  const handleImageClick = useCallback(
    (attachmentId: string) => {
      openMedia(attachmentId)
    },
    [openMedia]
  )

  const handleVideoClick = useCallback(
    (attachmentId: string) => {
      openMedia(attachmentId)
    },
    [openMedia]
  )

  const handleTextOpen = useCallback(
    (attachmentId: string) => {
      openMedia(attachmentId)
    },
    [openMedia]
  )

  if ((attachments?.length ?? 0) === 0 && additionalGalleryItems.length === 0) {
    return null
  }

  const allFileAttachments = [...fileAttachments, ...failedVideoAttachments]
  const hiddenInlineCount = imageAttachments.length - visibleImages.length
  const hasVisibleStrip = (attachments?.length ?? 0) > hiddenInlineCount
  const singleImage = visibleImages.length + pendingImagePlaceholders.length === 1 && videoAttachments.length === 0

  return (
    <>
      {hasVisibleStrip && (
        <div className={cn("flex flex-col gap-2 mt-2", className)}>
          {pendingUploadChips.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingUploadChips.map((chip) => (
                <PendingAttachmentChip key={chip.attachment.id} {...chip} />
              ))}
            </div>
          )}
          {(visibleImages.length > 0 || videoAttachments.length > 0 || pendingImagePlaceholders.length > 0) && (
            <div className="flex flex-wrap gap-2">
              {pendingImagePlaceholders.map((chip) => (
                <PendingImagePlaceholder key={chip.attachment.id} {...chip} single={singleImage} />
              ))}
              {visibleImages.map((attachment) => (
                <ImageAttachment
                  key={attachment.id}
                  attachment={attachment}
                  workspaceId={workspaceId}
                  onImageClick={handleImageClick}
                  isHighlighted={attachment.id === hoveredAttachmentId}
                  deferHydration={deferHydration}
                  single={singleImage}
                />
              ))}
              {videoAttachments.map((attachment) => (
                <VideoAttachment
                  key={attachment.id}
                  attachment={attachment}
                  workspaceId={workspaceId}
                  onVideoClick={handleVideoClick}
                  isHighlighted={attachment.id === hoveredAttachmentId}
                  deferHydration={deferHydration}
                />
              ))}
            </div>
          )}
          {audioAttachments.map((attachment) => (
            <AudioAttachment
              key={attachment.id}
              attachment={attachment}
              workspaceId={workspaceId}
              isHighlighted={attachment.id === hoveredAttachmentId}
              onOpen={openMedia}
            />
          ))}
          {(allFileAttachments.length > 0 ||
            markdownAttachments.length > 0 ||
            htmlAttachments.length > 0 ||
            pdfAttachments.length > 0 ||
            textAttachments.length > 0) && (
            <div className="flex flex-wrap gap-2">
              {markdownAttachments.map((attachment) => (
                <OpenableFileChip
                  key={attachment.id}
                  attachment={attachment}
                  isHighlighted={attachment.id === hoveredAttachmentId}
                  icon={FileText}
                  onOpen={handleTextOpen}
                />
              ))}
              {htmlAttachments.map((attachment) => (
                <OpenableFileChip
                  key={attachment.id}
                  attachment={attachment}
                  isHighlighted={attachment.id === hoveredAttachmentId}
                  icon={Globe}
                  onOpen={handleTextOpen}
                />
              ))}
              {pdfAttachments.map((attachment) => (
                <OpenableFileChip
                  key={attachment.id}
                  attachment={attachment}
                  isHighlighted={attachment.id === hoveredAttachmentId}
                  icon={FileText}
                  onOpen={handleTextOpen}
                />
              ))}
              {textAttachments.map((attachment) => (
                <OpenableFileChip
                  key={attachment.id}
                  attachment={attachment}
                  isHighlighted={attachment.id === hoveredAttachmentId}
                  icon={isHtmlAttachment(attachment) ? Globe : FileText}
                  onOpen={handleTextOpen}
                />
              ))}
              {allFileAttachments.map((attachment) => (
                <FileAttachment
                  key={attachment.id}
                  attachment={attachment}
                  workspaceId={workspaceId}
                  isHighlighted={attachment.id === hoveredAttachmentId}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {!galleryHost && <AttachmentGallery {...gallery} />}
    </>
  )
}

interface AttachmentGalleryProps {
  workspaceId: string
  images: AttachmentSummary[]
  videos: AttachmentSummary[]
  audio: AttachmentSummary[]
  markdown: AttachmentSummary[]
  html: AttachmentSummary[]
  pdfs: AttachmentSummary[]
  texts: AttachmentSummary[]
  additionalGalleryItems: GalleryItem[]
}

type SetHostedGallery = (gallery: AttachmentGalleryProps | null) => void

const NO_GALLERY_ITEMS: GalleryItem[] = []

const AttachmentGalleryHostContext = createContext<SetHostedGallery | null>(null)

/**
 * Draws the gallery of the attachment list beneath it from above the rows that
 * draw that list, so an open gallery, its fetched URLs and a playing video stay
 * as they are when the row underneath is replaced: a message's pending row
 * gives way to its sent row as the send lands.
 */
export function AttachmentGalleryHost({ children }: { children: ReactNode }) {
  const [gallery, setGallery] = useState<AttachmentGalleryProps | null>(null)
  return (
    <AttachmentGalleryHostContext.Provider value={setGallery}>
      {children}
      {gallery && <AttachmentGallery {...gallery} />}
    </AttachmentGalleryHostContext.Provider>
  )
}

export function useAttachmentGalleryHost(): SetHostedGallery | null {
  return useContext(AttachmentGalleryHostContext)
}

function AttachmentGallery({
  workspaceId,
  images,
  videos,
  audio,
  markdown,
  html,
  pdfs,
  texts,
  additionalGalleryItems,
}: AttachmentGalleryProps) {
  const { mediaAttachmentId, openMedia, closeMedia } = useMediaGallery()
  const galleryIds = useMemo(
    () =>
      new Set([
        ...[images, videos, audio, markdown, html, pdfs, texts].flat().map((a) => a.id),
        ...additionalGalleryItems.map((item) => item.attachmentId),
      ]),
    [images, videos, audio, markdown, html, pdfs, texts, additionalGalleryItems]
  )
  const selectedAttachmentId = mediaAttachmentId && galleryIds.has(mediaAttachmentId) ? mediaAttachmentId : null

  const selectedUrlKind: GalleryUrlKind = useMemo(() => {
    if (!selectedAttachmentId) return null
    if (videos.some((a) => a.id === selectedAttachmentId)) return "video"
    const isDocument =
      markdown.some((a) => a.id === selectedAttachmentId) ||
      html.some((a) => a.id === selectedAttachmentId) ||
      pdfs.some((a) => a.id === selectedAttachmentId) ||
      texts.some((a) => a.id === selectedAttachmentId)
    return isDocument ? "document" : null
  }, [selectedAttachmentId, videos, markdown, html, pdfs, texts])

  const galleryUrls = useGalleryAttachmentUrls(workspaceId, selectedAttachmentId, selectedUrlKind)

  // Image URLs are deterministic content URLs (no presign), so they're set
  // synchronously; the gallery only loads the current item's full-resolution
  // bytes, and the sidebar reuses the inline thumbnail variant straight from
  // browser cache. Video playback keeps the lazy presigned URL (bytes stream
  // straight from S3 with native Range support).
  const galleryItems: GalleryItem[] = useMemo(() => {
    const imageItems: GalleryItem[] = images.map((a) => ({
      type: "image" as const,
      url: attachmentContentUrl(workspaceId, a.id),
      thumbnailUrl: attachmentContentUrl(workspaceId, a.id, { variant: "thumbnail" }),
      filename: a.filename,
      attachmentId: a.id,
    }))

    const videoItems: GalleryItem[] = videos
      .filter((a) => a.processingStatus === "completed" || a.processingStatus === "skipped")
      .map((a) => {
        const videoUrl = galleryUrls.get(a.id) ?? ""
        // Skipped transcodes have no thumbnail object; the variant URL would
        // fall through to raw video bytes, which an <img> can't render.
        const thumbnailUrl =
          a.processingStatus === "completed" ? attachmentContentUrl(workspaceId, a.id, { variant: "thumbnail" }) : ""
        return {
          type: "video" as const,
          url: videoUrl,
          thumbnailUrl,
          filename: a.filename,
          attachmentId: a.id,
        }
      })

    const audioItems: GalleryItem[] = audio.map((a) => ({
      type: "audio" as const,
      url: audioContentUrl(workspaceId, a),
      filename: a.filename,
      attachmentId: a.id,
      sizeBytes: a.sizeBytes,
      audio: a.audio,
    }))

    const markdownItems: GalleryItem[] = markdown.map((a) => ({
      type: "markdown" as const,
      url: galleryUrls.get(a.id) ?? "",
      filename: a.filename,
      attachmentId: a.id,
    }))

    const htmlItems: GalleryItem[] = html.map((a) => ({
      type: "html" as const,
      url: galleryUrls.get(a.id) ?? "",
      filename: a.filename,
      attachmentId: a.id,
    }))

    const pdfItems: GalleryItem[] = pdfs.map((a) => ({
      type: "pdf" as const,
      url: galleryUrls.get(a.id) ?? "",
      filename: a.filename,
      attachmentId: a.id,
    }))

    const textItems: GalleryItem[] = texts.map((a) => ({
      type: "text" as const,
      url: galleryUrls.get(a.id) ?? "",
      filename: a.filename,
      attachmentId: a.id,
    }))

    return [
      ...imageItems,
      ...videoItems,
      ...audioItems,
      ...markdownItems,
      ...htmlItems,
      ...pdfItems,
      ...textItems,
      ...additionalGalleryItems,
    ]
  }, [workspaceId, images, videos, audio, markdown, html, pdfs, texts, galleryUrls, additionalGalleryItems])

  // Track selected item by ID — derived index stays correct even as galleryItems grows
  const galleryIndex = selectedAttachmentId
    ? galleryItems.findIndex((g) => g.attachmentId === selectedAttachmentId)
    : -1

  return (
    <MediaGallery
      isOpen={selectedAttachmentId !== null && galleryIndex !== -1}
      onClose={closeMedia}
      items={galleryItems}
      initialIndex={Math.max(0, galleryIndex)}
      workspaceId={workspaceId}
      onItemChange={openMedia}
    />
  )
}
