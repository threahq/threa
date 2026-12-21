import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { useQuery, type UseQueryResult } from "@tanstack/react-query"
import { categoryFromMime, isAudioAttachment } from "@threahq/types"
import {
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  Copy,
  Download,
  Eye,
  ChannelIcon,
  OpenInAppIcon,
} from "@/components/icons"
import {
  attachmentContentUrl,
  attachmentsApi,
  type AttachmentExtractionContent,
  type AttachmentSearchItem,
} from "@/api/attachments"
import { AudioPlayer, playableAudioVariant } from "@/components/media-player/audio-player"
import { AudioScope } from "@/components/media-player/audio-session"
import { EmojiText } from "@/components/workspace-emoji"
import { useRecoverableSrc } from "@/components/media-player/use-recoverable-src"
import { useUnloadOnUnmount } from "@/components/media-player/release-media"
import { resolveVideoUrl } from "@/components/gallery/use-gallery-attachment-urls"
import { Button } from "@/components/ui/button"
import { HtmlViewer } from "@/components/gallery/html-viewer"
import { MarkdownViewer } from "@/components/gallery/markdown-viewer"
import { PdfViewer } from "@/components/gallery/pdf-viewer"
import { ProgressiveImage } from "@/components/ui/progressive-image"
import { useFormattedDate } from "@/hooks"
import { documentViewer, isRenderableImageAttachment } from "@/lib/attachment-kind"
import { downloadAttachment } from "@/lib/image-utils"
import { stripMarkdownToInline } from "@/lib/markdown"
import { formatFileSize } from "@/lib/file-size"
import { MetaLine } from "@/components/ui/meta-line"
import { CATEGORY_META } from "./category"
import { attachmentSource } from "./source-link"
import { cn } from "@/lib/utils"
import { surfaceVariants } from "@/components/ui/surface"

interface ExplorerPreviewProps {
  workspaceId: string
  item: AttachmentSearchItem | null
}

function ExplorerVideo({ src, refreshSrc }: { src: string; refreshSrc: () => Promise<string> }) {
  const source = useRecoverableSrc(src, refreshSrc)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  useUnloadOnUnmount(video)
  return (
    <video
      ref={setVideo}
      src={source.src}
      controls
      className="block max-h-[50vh] min-w-0 max-w-full"
      onLoadedMetadata={(e) => source.onLoadedMetadata(e.currentTarget)}
      onError={(e) => source.onError(e.currentTarget)}
    />
  )
}

export function ExplorerPreview({ workspaceId, item }: ExplorerPreviewProps) {
  const { formatFull } = useFormattedDate()
  const [rawUrl, setRawUrl] = useState<string | null>(null)
  const [processedUrl, setProcessedUrl] = useState<string | null>(null)
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isTruncated, setIsTruncated] = useState(false)
  const [rawMode, setRawMode] = useState(false)
  const previewRef = useRef<HTMLPreElement | null>(null)
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const currentAttachmentIdRef = useRef<string | null>(item?.id ?? null)

  useEffect(() => {
    currentAttachmentIdRef.current = item?.id ?? null
    setExpanded(false)
    setCopied(false)
    setIsTruncated(false)
    setRawMode(false)
    if (copyResetTimerRef.current) {
      clearTimeout(copyResetTimerRef.current)
      copyResetTimerRef.current = null
    }
  }, [item?.id])

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current)
    }
  }, [])

  useLayoutEffect(() => {
    if (expanded) return
    const el = previewRef.current
    if (!el) return
    const measure = () => setIsTruncated(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [expanded, item?.id, item?.extraction?.summary])

  const attachmentId = item?.id
  const fullExtraction = useQuery<AttachmentExtractionContent>({
    queryKey: ["attachment-extraction", workspaceId, attachmentId],
    queryFn: () => {
      if (!attachmentId) throw new Error("Missing attachment id")
      return attachmentsApi.getExtraction(workspaceId, attachmentId)
    },
    enabled: Boolean(attachmentId) && expanded,
    staleTime: 5 * 60_000,
  })

  const handleCopy = useCallback(async () => {
    if (!item) return
    const copiedAttachmentId = item.id
    try {
      const data = fullExtraction.data ?? (await attachmentsApi.getExtraction(workspaceId, item.id))
      const text = data.fullText ?? data.summary
      await navigator.clipboard.writeText(text)
      if (currentAttachmentIdRef.current !== copiedAttachmentId) return
      setCopied(true)
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current)
      copyResetTimerRef.current = setTimeout(() => {
        setCopied(false)
        copyResetTimerRef.current = null
      }, 2000)
    } catch {}
  }, [item, workspaceId, fullExtraction.data])

  const category = item ? categoryFromMime(item.mimeType) : null
  const renderableImage = item ? isRenderableImageAttachment(item) : false

  useEffect(() => {
    setRawUrl(null)
    setProcessedUrl(null)
    setThumbnailUrl(null)
    setPreviewError(null)
    if (!item) return
    let cancelled = false
    if (renderableImage) {
      attachmentsApi
        .getDownloadUrl(workspaceId, item.id, { variant: "thumbnail" })
        .then((url) => {
          if (!cancelled) setThumbnailUrl(url)
        })
        .catch(() => {})
    }
    attachmentsApi
      .getDownloadUrl(workspaceId, item.id, { variant: "raw" })
      .then((url) => {
        if (!cancelled) setRawUrl(url)
      })
      .catch((err) => {
        if (cancelled) return
        setPreviewError(err instanceof Error ? err.message : "Failed to load preview")
      })
    if (category === "video" && item.processingStatus === "completed") {
      attachmentsApi
        .getDownloadUrl(workspaceId, item.id, { variant: "processed" })
        .then((url) => {
          if (!cancelled) setProcessedUrl(url)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [workspaceId, item, category, renderableImage])

  if (!item || !category) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10 text-center text-sm text-muted-foreground">
        Select a file to preview it here.
      </div>
    )
  }

  const selected = item
  const meta = CATEGORY_META[category]
  const Icon = meta.icon
  const source = attachmentSource(workspaceId, selected)
  const playbackUrl = category === "video" ? (processedUrl ?? rawUrl) : rawUrl
  const viewer = documentViewer(selected)
  const isMarkdown = viewer === "markdown"
  const isHtml = viewer === "html"
  const isPdf = viewer === "pdf"
  const canToggleRaw = isMarkdown || isHtml

  function renderMedia() {
    if (previewError) {
      return <div className="px-6 py-4 text-xs text-muted-foreground">{previewError}</div>
    }
    if (renderableImage && (rawUrl || thumbnailUrl)) {
      return (
        <ProgressiveImage
          src={rawUrl}
          posterSrc={thumbnailUrl}
          alt={selected.filename}
          imgClassName="block max-h-[50vh] min-w-0 max-w-full"
        />
      )
    }
    if (isMarkdown && rawUrl) {
      return <MarkdownViewer url={rawUrl} filename={selected.filename} rawMode={rawMode} variant="inline" />
    }
    if (isHtml && rawUrl) {
      return <HtmlViewer url={rawUrl} filename={selected.filename} rawMode={rawMode} variant="inline" />
    }
    if (isPdf && rawUrl) {
      return <PdfViewer url={rawUrl} filename={selected.filename} variant="inline" />
    }
    if (isAudioAttachment(selected.mimeType, selected.filename)) {
      return (
        <AudioScope scope={selected.id}>
          <AudioPlayer
            trackKey={selected.id}
            filename={selected.filename}
            sizeBytes={selected.sizeBytes}
            audio={{ status: selected.processingStatus }}
            resolveSrc={() =>
              attachmentContentUrl(workspaceId, selected.id, {
                variant: playableAudioVariant(selected.processingStatus),
              })
            }
          />
        </AudioScope>
      )
    }
    if (!rawUrl) {
      return <Icon className="h-8 w-8 text-muted-foreground" />
    }
    if (category === "video") {
      return (
        <ExplorerVideo
          src={playbackUrl ?? rawUrl}
          refreshSrc={() => resolveVideoUrl(workspaceId, selected.id, { fresh: true })}
        />
      )
    }
    return (
      <a
        href={rawUrl}
        target="_blank"
        rel="noreferrer"
        className="group flex flex-col items-center gap-3 rounded-surface border border-transparent px-6 py-5 transition-colors hover:border-border hover:bg-card"
      >
        <Icon className="h-8 w-8 text-muted-foreground" />
        <span className="text-xs font-medium text-primary underline-offset-4 group-hover:underline">Open original</span>
      </a>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-[200px] items-center justify-center overflow-hidden bg-muted/30 px-4 py-6">
          {renderMedia()}
        </div>

        <div className="space-y-3 border-t p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pb-4">
          <div className="space-y-1">
            <div className="break-all text-sm font-medium">{item.filename}</div>
            <MetaLine
              className="text-xs text-muted-foreground"
              parts={[
                item.uploaderName,
                item.streamSlug && (
                  <>
                    <ChannelIcon className="mr-0.5 inline h-3 w-3 align-[-2px]" />
                    {item.streamSlug}
                  </>
                ),
                <span title={formatFull(new Date(item.createdAt))}>{formatFull(new Date(item.createdAt))}</span>,
                formatFileSize(item.sizeBytes),
              ]}
            />
          </div>

          {item.extraction?.summary ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-medium text-muted-foreground">Extract</div>
                <div className="flex items-center gap-1">
                  {isTruncated || expanded ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      className="px-2 text-xs"
                      onClick={() => setExpanded((v) => !v)}
                      aria-expanded={expanded}
                    >
                      {expanded ? (
                        <>
                          <ChevronUp className="h-3 w-3" />
                          Collapse
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3 w-3" />
                          Expand
                        </>
                      )}
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="ghost"
                    className="px-2 text-xs"
                    onClick={handleCopy}
                    aria-label="Copy full extraction"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
              {expanded ? (
                <ExpandedExtract item={item} query={fullExtraction} />
              ) : (
                <pre
                  ref={previewRef}
                  className={cn(
                    surfaceVariants({ kind: "sunken" }),
                    "line-clamp-5 whitespace-pre-wrap p-3 text-xs leading-relaxed text-foreground/80"
                  )}
                >
                  <EmojiText>{stripMarkdownToInline(item.extraction.summary)}</EmojiText>
                </pre>
              )}
            </div>
          ) : null}

          {item.referenceCount > 0 ? (
            <div className="text-xs text-muted-foreground">
              Referenced by {item.referenceCount} message{item.referenceCount === 1 ? "" : "s"}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2 pt-1">
            {source ? (
              <Button asChild>
                <Link to={source.to} onClick={source.onFollow} className="gap-1">
                  <OpenInAppIcon className="h-3.5 w-3.5" />
                  {source.kind === "doc" ? "Show in doc" : "Show message"}
                </Link>
              </Button>
            ) : null}
            {canToggleRaw ? (
              <Button
                variant="outline"
                onClick={() => setRawMode((v) => !v)}
                aria-pressed={rawMode}
                aria-label={rawMode ? "Show rendered preview" : "Show raw source"}
                className="gap-1"
              >
                {rawMode ? <Eye className="h-3.5 w-3.5" /> : <CodeXml className="h-3.5 w-3.5" />}
                {rawMode ? "Rendered" : "Source"}
              </Button>
            ) : null}
            {rawUrl ? (
              <Button
                variant="outline"
                className="gap-1"
                onClick={() => downloadAttachment(workspaceId, item.id, item.filename)}
              >
                <Download className="h-3.5 w-3.5" />
                {processedUrl ? "Original" : "Download"}
              </Button>
            ) : null}
            {processedUrl ? (
              <Button
                variant="ghost"
                className="gap-1"
                onClick={() =>
                  downloadAttachment(workspaceId, item.id, item.filename.replace(/\.[^.]+$/, ".mp4"), "processed")
                }
              >
                <Download className="h-3.5 w-3.5" />
                Processed (.mp4)
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}

interface ExpandedExtractProps {
  item: AttachmentSearchItem
  query: UseQueryResult<AttachmentExtractionContent>
}

function ExpandedExtract({ item, query }: ExpandedExtractProps) {
  if (query.isLoading) {
    return <p className="text-xs leading-relaxed text-muted-foreground">Loading…</p>
  }
  if (query.isError) {
    return <p className="text-xs leading-relaxed text-muted-foreground">Couldn't load the full extract.</p>
  }
  return (
    <pre
      className={cn(
        surfaceVariants({ kind: "sunken" }),
        "max-h-[50vh] overflow-y-auto whitespace-pre-wrap p-3 text-xs leading-relaxed text-foreground/80"
      )}
    >
      <EmojiText>
        {stripMarkdownToInline(query.data?.fullText ?? query.data?.summary ?? item.extraction?.summary ?? "")}
      </EmojiText>
    </pre>
  )
}
