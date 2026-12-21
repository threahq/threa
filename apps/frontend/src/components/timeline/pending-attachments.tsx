import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react"
import {
  LoaderCircle,
  FileText,
  Image as ImageIcon,
  File as FileIcon,
  Film,
  Globe,
  CircleAlert,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Pause,
  X,
} from "@/components/icons"
import { AttachmentPill, type AttachmentPillStatus } from "@/components/composer/attachment-pill"
import { MetaLine } from "@/components/ui/meta-line"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { useComposerPillDragHost } from "@/components/editor/composer-pill-dnd"
import type { ComposerPillDragHost } from "@/components/editor/composer-pill-drag-host"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useInputMode } from "@/hooks/use-input-mode"
import { MediaGallery, type GalleryItem } from "@/components/image-gallery"
import { pendingGalleryId } from "@/components/gallery/pending-gallery-id"
import { buildPendingGalleryItem, uploadGalleryType, type UploadGalleryType } from "@/components/gallery/upload-preview"
import { useDecryptedAttachment } from "@/hooks/use-decrypted-attachment"
import { getAttachmentRef, type AttachmentRef } from "@/lib/crypto/attachment-crypto"
import { attachmentContentUrl } from "@/api"
import type { PendingAttachment } from "@/hooks/use-attachments"
import { retryUpload } from "@/lib/uploads/upload-manager"
import { formatFileSize } from "@/lib/file-size"
import { PENDING_STATE_LABELS } from "@/lib/attachments/pending-state"
import { buildImageIndexByAttachment } from "./attachment-image-index"
import { pickFileToResume, RESUME_TOOLTIP } from "./resume-upload"
import { cn } from "@/lib/utils"

function iconForType(type: UploadGalleryType | null): typeof FileIcon {
  switch (type) {
    case "image":
      return ImageIcon
    case "video":
      return Film
    case "pdf":
    case "markdown":
    case "text":
      return FileText
    case "html":
      return Globe
    default:
      return FileIcon
  }
}

function TrayPillDraggable({
  host,
  attachment,
  imageIndex,
  children,
}: {
  host: ComposerPillDragHost | null
  attachment: PendingAttachment
  imageIndex: number | null
  children: ReactNode
}) {
  const inputMode = useInputMode()
  const draggable = host !== null
  const begin = (event: MouseEvent | TouchEvent, target: EventTarget) => {
    host?.clearActivationClickSuppression()
    if (!draggable) return
    if (target instanceof Element && target.closest("button")) return
    host.startTrayGesture(
      {
        kind: "tray",
        attachmentId: attachment.id,
        attrs: {
          id: attachment.id,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          status: "uploaded",
          imageIndex,
          error: null,
        },
      },
      event
    )
  }
  const hoverHighlights = draggable && inputMode === "mouse"
  useEffect(() => {
    if (!hoverHighlights) return
    return () => host?.highlightAttachment(null)
  }, [host, hoverHighlights])

  return (
    <span
      className={cn("inline-flex shrink-0", draggable && "cursor-grab")}
      style={{ touchAction: "pan-y" }}
      onMouseDown={(event) => begin(event.nativeEvent, event.target)}
      onTouchStart={(event) => begin(event.nativeEvent, event.target)}
      onMouseEnter={hoverHighlights ? () => host?.highlightAttachment(attachment.id) : undefined}
      onMouseLeave={hoverHighlights ? () => host?.highlightAttachment(null) : undefined}
    >
      {children}
    </span>
  )
}

const STATUS_MAP: Record<PendingAttachment["status"], AttachmentPillStatus> = {
  uploading: "pending",
  uploaded: "default",
  error: "error",
  paused: "pending",
}

function attachmentKey(a: PendingAttachment): string {
  return a.previewUrl ?? a.id
}

interface PreviewSource {
  type: UploadGalleryType | null
  thumb?: string
  full: string | null
  decrypting: boolean
}

interface TrayEntry {
  attachment: PendingAttachment
  key: string
  decryptRef?: AttachmentRef
  source: PreviewSource
}

interface DecryptState {
  url: string | null
  pending: boolean
}

function staticSrc(
  a: PendingAttachment,
  type: UploadGalleryType | null,
  workspaceId: string | undefined
): { thumb?: string; full: string } | null {
  if (type === null) return null
  if (a.previewUrl) return { thumb: type === "image" ? a.previewUrl : undefined, full: a.previewUrl }
  if (type !== "image" || !workspaceId || getAttachmentRef(a.id)) return null
  return {
    thumb: attachmentContentUrl(workspaceId, a.id, { variant: "thumbnail" }),
    full: attachmentContentUrl(workspaceId, a.id),
  }
}

function e2eRef(
  a: PendingAttachment,
  type: UploadGalleryType | null,
  workspaceId: string | undefined
): AttachmentRef | undefined {
  if (!workspaceId || a.previewUrl || type === null) return undefined
  return getAttachmentRef(a.id) ?? undefined
}

function E2eSourceProbe({
  sourceKey,
  attachmentRef,
  workspaceId,
  onResolve,
}: {
  sourceKey: string
  attachmentRef: AttachmentRef
  workspaceId: string
  onResolve: (key: string, state: DecryptState | null) => void
}) {
  const decrypted = useDecryptedAttachment(workspaceId, attachmentRef)
  const url = decrypted.status === "ready" ? decrypted.url : null
  const pending = decrypted.status === "pending"
  useEffect(() => {
    onResolve(sourceKey, { url, pending })
  }, [sourceKey, url, pending, onResolve])
  useEffect(() => () => onResolve(sourceKey, null), [sourceKey, onResolve])
  return null
}

interface ChipViewProps {
  attachment: PendingAttachment
  source: PreviewSource
  onRemove: (id: string) => void
  onCancelUpload: (id: string) => void
  onOpen: (key: string) => void
  referenceCount: number
  compact: boolean
  imageIndex: number | null
  dragHost: ComposerPillDragHost | null
}

function ChipView({
  attachment,
  source,
  onRemove,
  onCancelUpload,
  onOpen,
  referenceCount,
  compact,
  imageIndex,
  dragHost,
}: ChipViewProps) {
  const key = attachmentKey(attachment)
  const status = STATUS_MAP[attachment.status]
  const isUploading = attachment.status === "uploading"
  const isError = attachment.status === "error"
  const isPaused = attachment.status === "paused"
  const removeHandler = isUploading ? () => onCancelUpload(attachment.id) : () => onRemove(attachment.id)
  const removeLabel = isUploading ? `Cancel upload of ${attachment.filename}` : `Remove ${attachment.filename}`
  const canRetry = isError && attachment.canRetry === true
  let secondary: string | undefined = compact ? undefined : formatFileSize(attachment.sizeBytes)
  if (isError) secondary = canRetry ? "Retry" : "Failed"
  else if (isPaused) secondary = "Resume"

  const isGenericError =
    isError &&
    (attachment.error === "Internal server error" || attachment.error === "Upload failed" || !attachment.error)
  let tooltip: string | undefined
  if (isGenericError)
    tooltip = canRetry
      ? "We couldn't upload this file. Tap to retry."
      : "We couldn't upload this file. Please remove it and try again."
  else if (isError) tooltip = attachment.error
  else if (isPaused) tooltip = RESUME_TOOLTIP

  let Icon = iconForType(source.type)
  if (isUploading || source.decrypting) Icon = LoaderCircle
  else if (isError) Icon = CircleAlert
  else if (isPaused) Icon = Pause

  const canPreview = source.full !== null && !isError && !isPaused
  const guard = (run: () => void) => () => {
    if (dragHost?.activationClickSuppressed) return
    run()
  }
  let onActivate: (() => void) | undefined
  let activateLabel = `Preview ${attachment.filename}`
  if (canRetry) {
    onActivate = guard(() => retryUpload(attachment.id))
    activateLabel = `Retry upload of ${attachment.filename}`
  } else if (isPaused) {
    onActivate = guard(() => pickFileToResume(attachment.id, attachment.filename))
    activateLabel = `Resume upload of ${attachment.filename}`
  } else if (canPreview) onActivate = guard(() => onOpen(key))

  return (
    <TrayPillDraggable host={dragHost} attachment={attachment} imageIndex={imageIndex}>
      <AttachmentPill
        icon={Icon}
        thumbnailSrc={source.thumb}
        spinning={isUploading || source.decrypting}
        label={attachment.filename}
        secondary={secondary}
        status={status}
        tooltip={tooltip}
        onRemove={removeHandler}
        removeLabel={removeLabel}
        progress={isUploading ? attachment.progress : undefined}
        onActivate={onActivate}
        activateLabel={activateLabel}
        labelMaxWidth={compact ? "max-w-[72px]" : "max-w-[120px]"}
        referenceCount={referenceCount}
      />
    </TrayPillDraggable>
  )
}

function AttachmentListDrawer({
  open,
  onOpenChange,
  onAnimationEnd,
  entries,
  onOpenPreview,
  onRemove,
  onCancelUpload,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAnimationEnd: (open: boolean) => void
  entries: TrayEntry[]
  onOpenPreview: (key: string) => void
  onRemove: (id: string) => void
  onCancelUpload: (id: string) => void
}) {
  const failed = entries.map((entry) => entry.attachment).filter((a) => a.status === "error")
  const retryable = failed.filter((a) => a.canRetry === true)
  return (
    <Drawer open={open} onOpenChange={onOpenChange} onAnimationEnd={onAnimationEnd}>
      <DrawerContent className="max-h-[85dvh]">
        <DrawerTitle className="px-4 pt-1 text-sm font-medium">Attachments</DrawerTitle>
        <p className="px-4 pb-2 text-xs text-muted-foreground">
          <MetaLine
            parts={[
              `${entries.length} ${entries.length === 1 ? "file" : "files"}`,
              failed.length > 0 && <span className="font-medium text-destructive">{failed.length} failed</span>,
            ]}
          />
        </p>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2">
          {entries.map(({ attachment, key, source }) => {
            const isUploading = attachment.status === "uploading"
            const isError = attachment.status === "error"
            const isPaused = attachment.status === "paused"
            let Icon = iconForType(source.type)
            if (isUploading || source.decrypting) Icon = LoaderCircle
            else if (isError) Icon = CircleAlert
            else if (isPaused) Icon = Pause
            let statusText: ReactNode = formatFileSize(attachment.sizeBytes)
            if (isUploading) statusText = `Uploading — ${Math.round((attachment.progress ?? 0) * 100)}%`
            else if (isError) statusText = attachment.error || "Upload failed"
            else if (isPaused) statusText = PENDING_STATE_LABELS.paused
            const canPreview = source.full !== null && !isError && !isPaused
            const leading =
              source.thumb && !isError ? (
                <img
                  src={source.thumb}
                  alt=""
                  className="h-8 w-8 shrink-0 rounded-control object-cover"
                  draggable={false}
                />
              ) : (
                <span
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-muted/60 text-muted-foreground",
                    isError && "bg-destructive/10 text-destructive"
                  )}
                >
                  <Icon className={cn("h-4 w-4", (isUploading || source.decrypting) && "animate-spin")} />
                </span>
              )
            const details = (
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm">{attachment.filename}</span>
                <span className={cn("block truncate text-xs text-muted-foreground", isError && "text-destructive")}>
                  {statusText}
                </span>
              </span>
            )
            return (
              <li key={key} className="flex items-center gap-3 border-b border-border/50 px-2 py-2.5 last:border-b-0">
                {canPreview ? (
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-control active:bg-muted"
                    onClick={() => onOpenPreview(key)}
                    aria-label={`Preview ${attachment.filename}`}
                  >
                    {leading}
                    {details}
                  </button>
                ) : (
                  <span className="flex min-w-0 flex-1 items-center gap-3">
                    {leading}
                    {details}
                  </span>
                )}
                {isError && attachment.canRetry === true && (
                  <button
                    type="button"
                    className="px-2 py-1.5 text-xs font-medium text-primary"
                    onClick={() => void retryUpload(attachment.id)}
                    aria-label={`Retry upload of ${attachment.filename}`}
                  >
                    Retry
                  </button>
                )}
                {isPaused && (
                  <button
                    type="button"
                    className="px-2 py-1.5 text-xs font-medium text-primary"
                    onClick={() => pickFileToResume(attachment.id, attachment.filename)}
                    aria-label={`Resume upload of ${attachment.filename}`}
                  >
                    Resume
                  </button>
                )}
                <button
                  type="button"
                  className="rounded-full p-1.5 text-muted-foreground active:bg-muted"
                  onClick={() => (isUploading ? onCancelUpload(attachment.id) : onRemove(attachment.id))}
                  aria-label={isUploading ? `Cancel upload of ${attachment.filename}` : `Remove ${attachment.filename}`}
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            )
          })}
        </ul>
        {failed.length > 0 && (
          <div className="flex gap-2 px-4 pt-2 pb-[max(12px,env(safe-area-inset-bottom))]">
            <Button
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => {
                for (const a of failed) onRemove(a.id)
              }}
            >
              Remove failed
            </Button>
            {retryable.length > 0 && (
              <Button
                size="sm"
                className="flex-1"
                onClick={() => {
                  for (const a of retryable) void retryUpload(a.id)
                }}
              >
                Retry {retryable.length}
              </Button>
            )}
          </div>
        )}
      </DrawerContent>
    </Drawer>
  )
}

interface PendingAttachmentsProps {
  attachments: PendingAttachment[]
  onRemove: (id: string) => void
  onCancelUpload?: (id: string) => void
  beforePills?: ReactNode
  workspaceId?: string
  referenceCounts?: ReadonlyMap<string, number>
  resting?: boolean
}

export function PendingAttachments({
  attachments,
  onRemove,
  onCancelUpload,
  beforePills,
  workspaceId,
  referenceCounts,
  resting = false,
}: PendingAttachmentsProps) {
  const isMobile = useIsMobileOrCoarse()
  const dragHost = useComposerPillDragHost()
  const [collapsed, setCollapsed] = useState(isMobile)
  useLayoutEffect(() => setCollapsed(isMobile), [isMobile])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerExiting, setDrawerExiting] = useState(false)
  const handleDrawerOpenChange = useCallback((open: boolean) => {
    setDrawerOpen(open)
    if (!open) setDrawerExiting(true)
  }, [])
  const handleDrawerAnimationEnd = useCallback((open: boolean) => {
    if (!open) setDrawerExiting(false)
  }, [])
  const attachmentCount = attachments.length
  useEffect(() => {
    if (attachmentCount === 0 && drawerOpen) handleDrawerOpenChange(false)
  }, [attachmentCount, drawerOpen, handleDrawerOpenChange])
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [decryptedByKey, setDecryptedByKey] = useState<ReadonlyMap<string, DecryptState>>(new Map())

  const onResolveDecrypted = useCallback((key: string, state: DecryptState | null) => {
    setDecryptedByKey((prev) => {
      const current = prev.get(key)
      if ((current?.url ?? null) === (state?.url ?? null) && (current?.pending ?? null) === (state?.pending ?? null))
        return prev
      const next = new Map(prev)
      if (state) next.set(key, state)
      else next.delete(key)
      return next
    })
  }, [])

  const entries = useMemo<TrayEntry[]>(
    () =>
      attachments.map((attachment) => {
        const type = uploadGalleryType(attachment)
        const key = attachmentKey(attachment)
        const decryptRef = e2eRef(attachment, type, workspaceId)
        let source: PreviewSource
        if (decryptRef) {
          const decrypt = decryptedByKey.get(key)
          const url = decrypt?.url ?? null
          source = {
            type,
            thumb: type === "image" && url ? url : undefined,
            full: url,
            decrypting: decrypt?.pending ?? true,
          }
        } else {
          const src = staticSrc(attachment, type, workspaceId)
          source = { type, thumb: src?.thumb, full: src?.full ?? null, decrypting: false }
        }
        return { attachment, key, decryptRef, source }
      }),
    [attachments, workspaceId, decryptedByKey]
  )

  const imageIndexes = useMemo(() => buildImageIndexByAttachment(attachments), [attachments])

  const galleryItems = useMemo<GalleryItem[]>(
    () =>
      entries.flatMap(({ attachment, key, source }) =>
        source.type && source.full ? [buildPendingGalleryItem(source.type, source.full, attachment.filename, key)] : []
      ),
    [entries]
  )

  if (attachments.length === 0 && !beforePills && !drawerOpen && !drawerExiting) return null

  const galleryIndex = openKey ? galleryItems.findIndex((g) => g.attachmentId === pendingGalleryId(openKey)) : -1

  const failedCount = attachments.filter((a) => a.status === "error").length
  const uploadingCount = attachments.filter((a) => a.status === "uploading").length
  const retryableIds = attachments.filter((a) => a.status === "error" && a.canRetry === true).map((a) => a.id)
  const CollapseChevron = collapsed ? ChevronDown : ChevronUp
  const foldChips = (isMobile && resting) || (collapsed && attachments.length > 0)

  const rollupSummary = (
    <MetaLine
      truncate
      parts={[
        `${attachments.length} ${attachments.length === 1 ? "file" : "files"}`,
        uploadingCount > 0 && `${uploadingCount} uploading`,
        failedCount > 0 && <span className="font-medium text-destructive">{failedCount} failed</span>,
      ]}
    />
  )

  return (
    <>
      {workspaceId &&
        entries.map(({ key, decryptRef }) =>
          decryptRef ? (
            <E2eSourceProbe
              key={key}
              sourceKey={key}
              attachmentRef={decryptRef}
              workspaceId={workspaceId}
              onResolve={onResolveDecrypted}
            />
          ) : null
        )}
      {attachments.length > 0 && (
        <div
          className="mb-1.5 flex h-6 shrink-0 items-center gap-3 text-xs text-muted-foreground"
          onMouseDown={(event) => event.preventDefault()}
        >
          {isMobile ? (
            <button
              type="button"
              className="flex min-w-0 items-center gap-1"
              onClick={() => setDrawerOpen(true)}
              aria-label="Show all attachments"
            >
              {rollupSummary}
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            </button>
          ) : (
            <span className="flex min-w-0 items-center gap-1">{rollupSummary}</span>
          )}
          {retryableIds.length > 0 && (
            <button
              type="button"
              className="shrink-0 font-medium text-primary"
              onClick={() => {
                for (const id of retryableIds) void retryUpload(id)
              }}
            >
              Retry {retryableIds.length}
            </button>
          )}
          {!resting && (
            <button
              type="button"
              className="-m-1 ml-auto shrink-0 p-1"
              onClick={() => setCollapsed((value) => !value)}
              aria-label={collapsed ? "Show attachment chips" : "Hide attachment chips"}
            >
              <CollapseChevron className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
      {!foldChips && (attachments.length > 0 || beforePills) && (
        <div
          data-testid="attachment-chip-row"
          className={cn(
            "flex shrink-0 flex-wrap items-center mb-3 overflow-y-auto",
            isMobile ? "max-h-[96px] gap-1.5" : "max-h-[120px] gap-2"
          )}
        >
          {beforePills}
          {entries.map(({ attachment, key, source }) => (
            <ChipView
              key={key}
              attachment={attachment}
              source={source}
              onRemove={onRemove}
              onCancelUpload={onCancelUpload ?? onRemove}
              onOpen={setOpenKey}
              referenceCount={referenceCounts?.get(attachment.id) ?? 0}
              compact={isMobile}
              imageIndex={imageIndexes.get(attachment) ?? null}
              dragHost={dragHost}
            />
          ))}
        </div>
      )}
      {isMobile && (attachments.length > 0 || drawerOpen || drawerExiting) && (
        <AttachmentListDrawer
          open={drawerOpen}
          onOpenChange={handleDrawerOpenChange}
          onAnimationEnd={handleDrawerAnimationEnd}
          entries={entries}
          onOpenPreview={setOpenKey}
          onRemove={onRemove}
          onCancelUpload={onCancelUpload ?? onRemove}
        />
      )}

      {workspaceId && galleryItems.length > 0 && (
        <MediaGallery
          isOpen={galleryIndex !== -1}
          onClose={() => setOpenKey(null)}
          items={galleryItems}
          initialIndex={Math.max(0, galleryIndex)}
          workspaceId={workspaceId}
        />
      )}
    </>
  )
}
