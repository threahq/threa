import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import {
  X,
  AudioLines,
  Download,
  Copy,
  Check,
  ChevronLeft,
  ChevronRight,
  PanelRightClose,
  PanelRightOpen,
  LoaderCircle,
  Play,
  FileText,
  Globe,
  CodeXml,
  Eye,
} from "@/components/icons"
import { TopbarLoadingIndicator } from "@/components/layout/topbar-loading-indicator"
import { downloadAttachment, copyImage } from "@/lib/image-utils"
import { useIsMobile } from "@/hooks/use-mobile"
import { useInputMode } from "@/hooks/use-input-mode"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { cn } from "@/lib/utils"
import { ZoomableImage, type ZoomableImageHandle } from "@/components/gallery/zoomable-image"
import { isGiphyGalleryId } from "@/components/gallery/giphy-gallery-id"
import { isLinkPreviewGalleryId } from "@/components/gallery/link-preview-gallery-id"
import { isPendingGalleryId } from "@/components/gallery/pending-gallery-id"
import { useStoryboard } from "@/components/media-player/use-storyboard"
import { buildEmbedPlaybackSrc } from "@/components/gallery/video-embed"
import type { AttachmentAudioSummary, VideoPreviewProvider } from "@threahq/types"
import { DOUBLE_TAP_MS } from "@/hooks/use-zoom-pan"
import { ZoomControls } from "@/components/gallery/zoom-controls"
import { MarkdownViewer } from "@/components/gallery/markdown-viewer"
import { HtmlViewer } from "@/components/gallery/html-viewer"
import { PdfViewer } from "@/components/gallery/pdf-viewer"
import { TextViewer } from "@/components/gallery/text-viewer"
import { fetchAttachmentText } from "@/api/attachment-text"
import { resolveVideoUrl } from "@/components/gallery/use-gallery-attachment-urls"
import { DownloadVariantsMenu } from "@/components/media-player/download-variants-menu"
import { SCRUB_SELECTOR } from "@/components/media-player/use-scrub"
import { AudioPlayer } from "@/components/media-player/audio-player"
import type { MediaKeyHandle } from "@/components/media-player/media-keys"
import { VideoPlayer, VideoPoster } from "@/components/media-player/video-player"

export type GalleryItem =
  | { type: "image"; url: string; thumbnailUrl: string; filename: string; attachmentId: string }
  | { type: "video"; url: string; thumbnailUrl: string; filename: string; attachmentId: string }
  | {
      type: "video-embed"
      url: string
      embedUrl: string
      provider: VideoPreviewProvider
      posterUrl: string | null
      aspectRatio: number
      filename: string
      attachmentId: string
    }
  | {
      type: "audio"
      url: string
      filename: string
      attachmentId: string
      sizeBytes: number
      audio?: AttachmentAudioSummary
    }
  | { type: "markdown"; url: string; filename: string; attachmentId: string }
  | { type: "html"; url: string; filename: string; attachmentId: string }
  | { type: "pdf"; url: string; filename: string; attachmentId: string }
  | { type: "text"; url: string; filename: string; attachmentId: string }

const GALLERY_TYPE_LABELS: Record<GalleryItem["type"], string> = {
  image: "Image",
  video: "Video",
  "video-embed": "Video",
  audio: "Audio",
  markdown: "Markdown document",
  html: "HTML document",
  pdf: "PDF document",
  text: "Text document",
}

const CHROME_IDLE_MS = 2500

const OWNS_TOUCH_SELECTOR = "[data-gallery-text-viewer],[data-gallery-owns-touch]"

function copyLabelForType(type: GalleryItem["type"] | undefined): string {
  if (type === "image") return "Copy image"
  if (type === "text") return "Copy text"
  return "Copy source"
}

function truncateMiddle(filename: string, maxLength: number): string {
  if (filename.length <= maxLength) return filename
  const ellipsis = "…"
  const budget = maxLength - ellipsis.length
  const head = Math.ceil(budget / 2)
  const tail = Math.floor(budget / 2)
  return filename.slice(0, head) + ellipsis + filename.slice(-tail)
}

interface MediaGalleryProps {
  isOpen: boolean
  onClose: () => void
  items: GalleryItem[]
  initialIndex: number
  workspaceId: string
  onItemChange?: (attachmentId: string) => void
}

interface GalleryVideoBindings {
  ref: React.Ref<MediaKeyHandle>
  chromeVisible: boolean
  onChromeTap: () => void
  onActivity: (playing: boolean) => void
  workspaceId: string
}

function GalleryVideoPlayer({
  item,
  bindings,
}: {
  item: Extract<GalleryItem, { type: "video" }>
  bindings: GalleryVideoBindings
}) {
  const storyboard = useStoryboard(bindings.workspaceId, item.attachmentId)
  return (
    <VideoPlayer
      ref={bindings.ref}
      src={item.url}
      poster={item.thumbnailUrl || undefined}
      filename={item.filename}
      chromeVisible={bindings.chromeVisible}
      onChromeTap={bindings.onChromeTap}
      onActivity={bindings.onActivity}
      storyboard={storyboard}
      refreshSrc={
        isPendingGalleryId(item.attachmentId)
          ? undefined
          : () => resolveVideoUrl(bindings.workspaceId, item.attachmentId, { fresh: true })
      }
    />
  )
}

interface GalleryMediaContentProps {
  current: GalleryItem
  isActive?: boolean
  isCurrent?: boolean
  zoomableRef?: React.Ref<ZoomableImageHandle>
  onZoomChange?: (zoomed: boolean) => void
  onScaleChange?: (scale: number) => void
  rawMode?: boolean
  videoPlayer?: GalleryVideoBindings
  audioPlayerRef?: React.Ref<MediaKeyHandle>
}

function GalleryMediaContent({
  current,
  isActive = true,
  isCurrent = isActive,
  zoomableRef,
  onZoomChange,
  onScaleChange,
  rawMode = false,
  videoPlayer,
  audioPlayerRef,
}: GalleryMediaContentProps) {
  if (current.type === "audio") {
    if (!isCurrent) {
      return (
        <div className="absolute inset-0 flex items-center justify-center">
          <AudioLines className="h-10 w-10 text-white/30" />
        </div>
      )
    }
    return (
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <AudioPlayer
          ref={audioPlayerRef}
          stage
          trackKey={current.attachmentId}
          filename={current.filename}
          sizeBytes={current.sizeBytes}
          audio={current.audio}
          resolveSrc={() => current.url}
        />
      </div>
    )
  }
  if (current.type === "markdown") {
    if (!isActive) {
      return (
        <div className="absolute inset-0 flex items-center justify-center">
          <FileText className="h-10 w-10 text-white/30" />
        </div>
      )
    }
    return <MarkdownViewer url={current.url} filename={current.filename} rawMode={rawMode} />
  }
  if (current.type === "html") {
    if (!isActive) {
      return (
        <div className="absolute inset-0 flex items-center justify-center">
          <Globe className="h-10 w-10 text-white/30" />
        </div>
      )
    }
    return <HtmlViewer url={current.url} filename={current.filename} rawMode={rawMode} />
  }
  if (current.type === "pdf") {
    if (!isActive) {
      return (
        <div className="absolute inset-0 flex items-center justify-center">
          <FileText className="h-10 w-10 text-white/30" />
        </div>
      )
    }
    return <PdfViewer url={current.url} filename={current.filename} />
  }
  if (current.type === "text") {
    if (!isActive) {
      return (
        <div className="absolute inset-0 flex items-center justify-center">
          <FileText className="h-10 w-10 text-white/30" />
        </div>
      )
    }
    return <TextViewer url={current.url} filename={current.filename} />
  }
  if (current.type === "video") {
    if (!videoPlayer) return <VideoPoster src={current.thumbnailUrl || undefined} alt={current.filename} />
    if (!current.url) return <VideoPoster alt={current.filename} loading />
    return <GalleryVideoPlayer key={current.attachmentId} item={current} bindings={videoPlayer} />
  }
  if (current.type === "video-embed") {
    if (!isCurrent) {
      return (
        <div className="absolute inset-0 flex items-center justify-center">
          {current.posterUrl ? (
            <img
              src={current.posterUrl}
              alt={current.filename}
              className="max-w-full max-h-full object-contain select-none"
              draggable={false}
            />
          ) : (
            <div className="h-16 w-16 rounded-full bg-white/10 backdrop-blur-sm flex items-center justify-center">
              <Play className="h-7 w-7 text-white/60 ml-0.5" fill="currentColor" />
            </div>
          )}
        </div>
      )
    }
    return (
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <div
          className="relative max-w-full max-h-full overflow-hidden rounded-surface bg-black shadow-2xl"
          style={{
            aspectRatio: current.aspectRatio,
            width: `min(100%, calc(85dvh * ${current.aspectRatio}))`,
          }}
        >
          <iframe
            src={buildEmbedPlaybackSrc(current.embedUrl, current.provider)}
            title={current.filename}
            className="absolute inset-0 h-full w-full"
            allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      </div>
    )
  }
  if (!current.url) {
    return (
      <div className="absolute inset-0">
        {current.thumbnailUrl && (
          <img
            src={current.thumbnailUrl}
            alt={current.filename}
            className="absolute inset-0 h-full w-full object-contain select-none"
            draggable={false}
          />
        )}
        <TopbarLoadingIndicator visible className="bottom-auto top-0" />
      </div>
    )
  }
  if (zoomableRef) {
    return (
      <ZoomableImage
        key={current.attachmentId}
        ref={zoomableRef}
        src={current.url}
        alt={current.filename}
        posterSrc={current.thumbnailUrl || undefined}
        onZoomChange={onZoomChange}
        onScaleChange={onScaleChange}
      />
    )
  }
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <img
        src={current.url}
        alt={current.filename}
        className="max-w-full max-h-full object-contain select-none"
        draggable={false}
      />
    </div>
  )
}

const THUMBNAIL_ICONS = { audio: AudioLines, markdown: FileText, html: Globe, pdf: FileText, text: FileText }

function GalleryThumbnailContent({ item }: { item: GalleryItem }) {
  if (item.type !== "image" && item.type !== "video" && item.type !== "video-embed") {
    const Icon = THUMBNAIL_ICONS[item.type]
    return (
      <div className="w-full h-20 min-w-0 flex flex-col items-center justify-center gap-1 bg-white/5 px-1">
        <Icon className="h-5 w-5 text-white/60" />
        <span className="block max-w-full overflow-hidden whitespace-nowrap text-[10px] text-white/50">
          {truncateMiddle(item.filename, 18)}
        </span>
      </div>
    )
  }
  if (item.type === "video" || item.type === "video-embed") {
    const poster = item.type === "video" ? item.thumbnailUrl : item.posterUrl
    if (!poster) {
      return (
        <div className="w-full h-20 flex items-center justify-center bg-gradient-to-br from-white/10 to-white/5">
          <div className="h-7 w-7 rounded-full bg-white/10 backdrop-blur-sm flex items-center justify-center">
            <Play className="h-3.5 w-3.5 text-white/60 ml-px" fill="currentColor" />
          </div>
        </div>
      )
    }
    return (
      <div className="relative w-full h-20 bg-black/40">
        <img
          src={poster}
          alt={item.filename}
          className="absolute inset-0 w-full h-full object-contain"
          loading="lazy"
          draggable={false}
        />
        <div className="absolute inset-0 flex items-center justify-center">
          <Play className="h-5 w-5 text-white drop-shadow-lg" fill="white" />
        </div>
      </div>
    )
  }
  const sidebarSrc = item.thumbnailUrl || item.url
  if (!sidebarSrc) {
    return (
      <div className="w-full h-20 flex items-center justify-center bg-white/5">
        <LoaderCircle className="h-4 w-4 animate-spin text-white/40" />
      </div>
    )
  }
  return (
    <div className="relative w-full h-20 bg-black/40">
      <img
        src={sidebarSrc}
        alt={item.filename}
        className="absolute inset-0 w-full h-full object-contain"
        loading="lazy"
        draggable={false}
      />
    </div>
  )
}

export function MediaGallery({ isOpen, onClose, items, initialIndex, workspaceId, onItemChange }: MediaGalleryProps) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex)
  const isMobile = useIsMobile()
  const inputModeTouch = useInputMode() === "touch"
  const touchCapable = useTouchCapable()
  const [panelOpen, setPanelOpen] = useState(true)
  const [showArrows, setShowArrows] = useState(false)
  const [rawMode, setRawMode] = useState(false)
  const [chromeVisible, setChromeVisible] = useState(true)
  const pendingChromeToggleRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelPendingChromeToggle = useCallback(() => {
    if (pendingChromeToggleRef.current) {
      clearTimeout(pendingChromeToggleRef.current)
      pendingChromeToggleRef.current = null
    }
  }, [])
  const actionBarRef = useRef<HTMLDivElement>(null)
  const chromeIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const keyboardDrivenRef = useRef(false)
  const pointerOnChromeRef = useRef(false)
  const cancelChromeIdle = useCallback(() => {
    if (chromeIdleRef.current) {
      clearTimeout(chromeIdleRef.current)
      chromeIdleRef.current = null
    }
  }, [])
  const scheduleChromeIdle = useCallback(() => {
    cancelChromeIdle()
    chromeIdleRef.current = setTimeout(() => {
      chromeIdleRef.current = null
      const bar = actionBarRef.current
      const menuOpen = bar?.closest("[data-media-gallery]")?.querySelector('[data-gallery-chrome] [data-state="open"]')
      if (pointerOnChromeRef.current || menuOpen) return
      const focusOnChrome = !!document.activeElement?.closest("[data-gallery-chrome]")
      if (focusOnChrome && keyboardDrivenRef.current) return
      if (focusOnChrome) {
        bar?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true })
      }
      setChromeVisible(false)
    }, CHROME_IDLE_MS)
  }, [cancelChromeIdle])
  const handleMousePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType !== "mouse") return
      keyboardDrivenRef.current = false
      pointerOnChromeRef.current = !!(e.target as HTMLElement).closest("[data-gallery-chrome]")
      setChromeVisible(true)
      scheduleChromeIdle()
    },
    [scheduleChromeIdle]
  )
  const [containerWidth, setContainerWidth] = useState(0)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const stripRef = useRef<HTMLDivElement | null>(null)
  const dismissWrapperRef = useRef<HTMLDivElement>(null)

  const zoomableRef = useRef<ZoomableImageHandle>(null)
  const playerRef = useRef<MediaKeyHandle>(null)
  const [isZoomed, setIsZoomed] = useState(false)
  const isZoomedRef = useRef(false)
  isZoomedRef.current = isZoomed
  const handleZoomChange = useCallback(
    (zoomed: boolean) => {
      setIsZoomed(zoomed)
      cancelPendingChromeToggle()
      if (!zoomed) setChromeVisible(true)
    },
    [cancelPendingChromeToggle]
  )

  const scaleListenersRef = useRef<Set<(scale: number) => void>>(new Set())
  const publishScale = useCallback((scale: number) => {
    for (const cb of scaleListenersRef.current) cb(scale)
  }, [])
  const subscribeScale = useCallback((cb: (scale: number) => void) => {
    scaleListenersRef.current.add(cb)
    return () => {
      scaleListenersRef.current.delete(cb)
    }
  }, [])

  const touchStartX = useRef(0)
  const touchStartY = useRef(0)
  const touchStartStripX = useRef(0)
  const touchDeltaX = useRef(0)
  const touchDeltaY = useRef(0)
  const isSwiping = useRef(false)
  const swipeAxis = useRef<"x" | "y" | null>(null)
  const didSwipe = useRef(false)
  const lastTouchX = useRef(0)
  const lastTouchTime = useRef(0)
  const velocityX = useRef(0)
  const skipGesture = useRef(false)

  const currentIndexRef = useRef(currentIndex)
  currentIndexRef.current = currentIndex

  const thumbnailRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  const prevOpen = useRef(false)
  const justOpened = useRef(false)
  useLayoutEffect(() => {
    if (isOpen && !prevOpen.current) {
      setCurrentIndex(initialIndex)
      cancelPendingChromeToggle()
      setChromeVisible(true)
      pointerOnChromeRef.current = false
      keyboardDrivenRef.current = false
      justOpened.current = true
    }
    prevOpen.current = isOpen
  }, [isOpen, initialIndex, cancelPendingChromeToggle])

  const viewedIdRef = useRef<string | null>(null)
  const viewedIndexRef = useRef(initialIndex)
  useLayoutEffect(() => {
    if (justOpened.current) {
      justOpened.current = false
      viewedIdRef.current = items[initialIndex]?.attachmentId ?? null
      viewedIndexRef.current = initialIndex
      return
    }
    if (!isOpen) return
    const viewedId = viewedIdRef.current
    if (currentIndex === viewedIndexRef.current && viewedId) {
      const corrected = items.findIndex((i) => i.attachmentId === viewedId)
      if (corrected !== -1 && corrected !== currentIndex) {
        viewedIndexRef.current = corrected
        if (touchCapable && stripRef.current && containerWidth > 0) {
          stripRef.current.style.transition = "none"
          stripRef.current.style.transform = `translateX(${-corrected * containerWidth}px)`
        }
        setCurrentIndex(corrected)
        return
      }
    }
    viewedIdRef.current = items[currentIndex]?.attachmentId ?? null
    viewedIndexRef.current = currentIndex
  }, [items, isOpen, currentIndex, initialIndex, touchCapable, containerWidth])

  useEffect(() => {
    if (!isOpen || inputModeTouch) return
    scheduleChromeIdle()
    return cancelChromeIdle
  }, [isOpen, inputModeTouch, scheduleChromeIdle, cancelChromeIdle])

  useEffect(() => {
    const el = thumbnailRefs.current.get(currentIndex)
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }, [currentIndex])

  const roRef = useRef<ResizeObserver | null>(null)
  const setContainerNode = useCallback((node: HTMLDivElement | null) => {
    roRef.current?.disconnect()
    roRef.current = null
    containerRef.current = node
    if (!node) return
    if (node.offsetWidth > 0) setContainerWidth(node.offsetWidth)
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width
      if (w <= 0) return
      setContainerWidth(w)
      if (stripRef.current) {
        stripRef.current.style.transition = "none"
        stripRef.current.style.transform = `translateX(${-currentIndexRef.current * w}px)`
      }
    })
    ro.observe(node)
    roRef.current = ro
  }, [])

  const setStripNode = useCallback((node: HTMLDivElement | null) => {
    stripRef.current = node
    if (!node) return
    const w = node.parentElement?.offsetWidth ?? 0
    if (w <= 0) return
    setContainerWidth(w)
    node.style.transition = "none"
    node.style.transform = `translateX(${-currentIndexRef.current * w}px)`
  }, [])

  useLayoutEffect(() => {
    if (!touchCapable || containerWidth === 0 || !stripRef.current) return
    stripRef.current.style.transition = "none"
    stripRef.current.style.transform = `translateX(${-currentIndexRef.current * containerWidth}px)`
  }, [isOpen, touchCapable, containerWidth])

  const current = items[currentIndex] ?? null
  const hasPrev = currentIndex > 0
  const hasNext = currentIndex < items.length - 1
  const isMultiple = items.length > 1

  const goTo = useCallback(
    (index: number) => {
      if (index < 0 || index >= items.length) return
      zoomableRef.current?.reset()
      if (touchCapable && stripRef.current && containerWidth > 0) {
        stripRef.current.style.transition = "transform 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94)"
        stripRef.current.style.transform = `translateX(${-index * containerWidth}px)`
      }
      setCurrentIndex(index)
      const next = items[index]
      if (next) onItemChange?.(next.attachmentId)
    },
    [items, onItemChange, touchCapable, containerWidth]
  )

  const goPrev = useCallback(() => goTo(currentIndex - 1), [goTo, currentIndex])
  const goNext = useCallback(() => goTo(currentIndex + 1), [goTo, currentIndex])

  const [copyDone, setCopyDone] = useState(false)
  const [downloadDone, setDownloadDone] = useState(false)
  const copyResetRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const downloadResetRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (copyResetRef.current) clearTimeout(copyResetRef.current)
      if (downloadResetRef.current) clearTimeout(downloadResetRef.current)
      if (pendingChromeToggleRef.current) clearTimeout(pendingChromeToggleRef.current)
    },
    []
  )
  useEffect(() => {
    setCopyDone(false)
    setDownloadDone(false)
    if (copyResetRef.current) clearTimeout(copyResetRef.current)
    if (downloadResetRef.current) clearTimeout(downloadResetRef.current)
  }, [isOpen, current?.attachmentId])

  const handleDownload = useCallback(async () => {
    if (!current) return
    const ok = await downloadAttachment(workspaceId, current.attachmentId, current.filename)
    if (!ok) return
    setDownloadDone(true)
    if (downloadResetRef.current) clearTimeout(downloadResetRef.current)
    downloadResetRef.current = setTimeout(() => setDownloadDone(false), 1200)
  }, [workspaceId, current])

  const handleDownloadRaw = useCallback(async () => {
    if (!current || (current.type !== "video" && current.type !== "audio")) return
    await downloadAttachment(workspaceId, current.attachmentId, current.filename, "raw")
  }, [workspaceId, current])

  const handleDownloadProcessed = useCallback(async () => {
    if (!current || (current.type !== "video" && current.type !== "audio")) return
    const filename = current.filename.replace(/\.[^.]+$/, current.type === "video" ? ".mp4" : ".m4a")
    await downloadAttachment(workspaceId, current.attachmentId, filename, "processed")
  }, [workspaceId, current])

  const handleCopy = useCallback(async () => {
    if (!current?.url) return
    let ok = false
    if (current.type === "image") {
      ok = await copyImage(current.url)
    } else if (current.type === "markdown" || current.type === "html" || current.type === "text") {
      try {
        const text = await fetchAttachmentText(current.url)
        await navigator.clipboard.writeText(text)
        ok = true
      } catch {
        toast.error("Failed to copy text")
      }
    }
    if (!ok) return
    setCopyDone(true)
    if (copyResetRef.current) clearTimeout(copyResetRef.current)
    copyResetRef.current = setTimeout(() => setCopyDone(false), 1200)
  }, [current])

  const isGiphy = current ? isGiphyGalleryId(current.attachmentId) : false
  const isLinkPreviewImage = current ? isLinkPreviewGalleryId(current.attachmentId) : false
  const isPending = current ? isPendingGalleryId(current.attachmentId) : false
  const canDownload = !isGiphy && !isLinkPreviewImage && !isPending
  const canCopy =
    !isLinkPreviewImage &&
    (current?.type === "image" || current?.type === "markdown" || current?.type === "html" || current?.type === "text")
  const copyLabel = copyLabelForType(current?.type)
  const canToggleRaw = current?.type === "markdown" || current?.type === "html"
  const hasProcessedVariant = current?.type === "video" || (current?.type === "audio" && !!current.audio?.normalized)

  useEffect(() => {
    if (!isOpen) return
    function onKeyDown(e: KeyboardEvent) {
      const owner = e.target instanceof Element ? e.target.closest('[role="dialog"],[role="menu"]') : null
      if (owner && !owner.hasAttribute("data-media-gallery")) return
      if (!inputModeTouch) {
        if (e.key === "Tab") keyboardDrivenRef.current = true
        setChromeVisible(true)
        scheduleChromeIdle()
      }
      const type = items[currentIndex]?.type
      const isPlayer = type === "video" || type === "audio"
      if (isPlayer && playerRef.current?.handleKeyDown(e)) return
      const slider = e.target instanceof Element ? e.target.closest('[role="slider"]') : null
      if (slider && !slider.closest(SCRUB_SELECTOR)) return
      if (e.key === "ArrowUp" || (e.key === "ArrowLeft" && !isPlayer)) {
        e.preventDefault()
        goTo(currentIndex - 1)
      } else if (e.key === "ArrowDown" || (e.key === "ArrowRight" && !isPlayer)) {
        e.preventDefault()
        goTo(currentIndex + 1)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isOpen, currentIndex, items, goTo, inputModeTouch, scheduleChromeIdle])

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    e.stopPropagation()
    if (isZoomedRef.current || e.touches.length > 1) return
    const target = e.target as HTMLElement | null
    if (target?.closest(OWNS_TOUCH_SELECTOR) || document.fullscreenElement) {
      skipGesture.current = true
      return
    }
    skipGesture.current = false
    if (stripRef.current) {
      const matrix = new DOMMatrix(getComputedStyle(stripRef.current).transform)
      touchStartStripX.current = matrix.m41
      stripRef.current.style.transition = "none"
    }
    if (dismissWrapperRef.current) {
      dismissWrapperRef.current.style.transition = "none"
    }
    touchStartX.current = e.touches[0].clientX
    touchStartY.current = e.touches[0].clientY
    lastTouchX.current = e.touches[0].clientX
    lastTouchTime.current = Date.now()
    velocityX.current = 0
    touchDeltaX.current = 0
    touchDeltaY.current = 0
    isSwiping.current = false
    swipeAxis.current = null
  }, [])

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      e.stopPropagation()
      if (skipGesture.current) return
      if (isZoomedRef.current || e.touches.length > 1) return
      const dx = e.touches[0].clientX - touchStartX.current
      const dy = e.touches[0].clientY - touchStartY.current
      touchDeltaX.current = dx
      touchDeltaY.current = dy

      const now = Date.now()
      const dt = now - lastTouchTime.current
      if (dt > 0) velocityX.current = (e.touches[0].clientX - lastTouchX.current) / dt
      lastTouchX.current = e.touches[0].clientX
      lastTouchTime.current = now

      if (!isSwiping.current && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
        isSwiping.current = true
        swipeAxis.current = Math.abs(dx) >= Math.abs(dy) ? "x" : "y"
      }
      if (!isSwiping.current) return

      if (swipeAxis.current === "x") {
        if (!stripRef.current) return
        const atEdge = (dx > 0 && !hasPrev) || (dx < 0 && !hasNext)
        const effectiveDx = atEdge ? dx * 0.3 : dx
        stripRef.current.style.transform = `translateX(${touchStartStripX.current + effectiveDx}px)`
      } else {
        if (!dismissWrapperRef.current) return
        const effectiveDy = dy > 0 ? dy : dy * 0.1
        const opacity = Math.max(0.2, 1 - effectiveDy / 300)
        dismissWrapperRef.current.style.transform = `translateY(${effectiveDy}px)`
        dismissWrapperRef.current.style.opacity = String(opacity)
      }
    },
    [hasPrev, hasNext]
  )

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      e.stopPropagation()
      if (skipGesture.current) {
        skipGesture.current = false
        return
      }
      if (isZoomedRef.current) return
      const dx = touchDeltaX.current
      const dy = touchDeltaY.current
      const vx = velocityX.current

      if (isSwiping.current) {
        if (swipeAxis.current === "x") {
          const w = containerRef.current?.offsetWidth ?? window.innerWidth
          const distThreshold = w * 0.25
          const velThreshold = 0.3

          const goingNext = (dx < -distThreshold || vx < -velThreshold) && hasNext
          const goingPrev = (dx > distThreshold || vx > velThreshold) && hasPrev
          let targetIndex = currentIndex
          if (goingNext) targetIndex = currentIndex + 1
          else if (goingPrev) targetIndex = currentIndex - 1

          if (stripRef.current) {
            stripRef.current.style.transition = "transform 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94)"
            stripRef.current.style.transform = `translateX(${-targetIndex * w}px)`
          }

          if (targetIndex !== currentIndex) {
            didSwipe.current = true
            setCurrentIndex(targetIndex)
            const next = items[targetIndex]
            if (next) onItemChange?.(next.attachmentId)
          } else {
            didSwipe.current = false
          }
        } else if (swipeAxis.current === "y") {
          if (dy > 80) {
            if (dismissWrapperRef.current) {
              dismissWrapperRef.current.style.transition = "transform 0.3s ease-out, opacity 0.3s ease-out"
              dismissWrapperRef.current.style.transform = `translateY(${window.innerHeight}px)`
              dismissWrapperRef.current.style.opacity = "0"
            }
            didSwipe.current = true
            setTimeout(() => onClose(), 300)
          } else {
            if (dismissWrapperRef.current) {
              dismissWrapperRef.current.style.transition = "transform 0.2s ease-out, opacity 0.2s ease-out"
              dismissWrapperRef.current.style.transform = ""
              dismissWrapperRef.current.style.opacity = "1"
            }
          }
        }
      }

      isSwiping.current = false
      swipeAxis.current = null
    },
    [currentIndex, hasNext, hasPrev, items, onItemChange, onClose]
  )

  const toggleChromeDeferred = useCallback(() => {
    if (pendingChromeToggleRef.current) {
      cancelPendingChromeToggle()
      return
    }
    pendingChromeToggleRef.current = setTimeout(() => {
      pendingChromeToggleRef.current = null
      containerRef.current?.focus({ preventScroll: true })
      setChromeVisible((v) => !v)
    }, DOUBLE_TAP_MS)
  }, [cancelPendingChromeToggle])

  const handlePlayerActivity = useCallback(
    (playing: boolean) => {
      if (!inputModeTouch) return
      if (playing) scheduleChromeIdle()
      else cancelChromeIdle()
    },
    [inputModeTouch, scheduleChromeIdle, cancelChromeIdle]
  )

  const handleMobileTap = useCallback(
    (e: React.MouseEvent) => {
      if (!inputModeTouch) return
      const target = e.target as HTMLElement | null
      if (target?.closest(OWNS_TOUCH_SELECTOR)) return
      if (didSwipe.current) {
        didSwipe.current = false
        return
      }
      const rect = e.currentTarget.getBoundingClientRect()
      const zone = (e.clientX - rect.left) / rect.width
      const canNavigate = !isZoomedRef.current && isMultiple && current?.type !== "video"
      if (canNavigate && zone < 0.3 && hasPrev) {
        cancelPendingChromeToggle()
        goPrev()
      } else if (canNavigate && zone > 0.7 && hasNext) {
        cancelPendingChromeToggle()
        goNext()
      } else {
        toggleChromeDeferred()
      }
    },
    [
      inputModeTouch,
      isMultiple,
      hasPrev,
      hasNext,
      goPrev,
      goNext,
      cancelPendingChromeToggle,
      toggleChromeDeferred,
      current?.type,
    ]
  )

  const handleZoomIn = useCallback(() => zoomableRef.current?.zoomIn(), [])
  const handleZoomOut = useCallback(() => zoomableRef.current?.zoomOut(), [])
  const handleZoomReset = useCallback(() => zoomableRef.current?.reset(), [])

  const chromeHidden = !chromeVisible
  const videoPlayerBindings: GalleryVideoBindings = {
    ref: playerRef,
    chromeVisible,
    onChromeTap: toggleChromeDeferred,
    onActivity: handlePlayerActivity,
    workspaceId,
  }
  const showFilenameBar = current?.type !== "video" || !current.url
  const actionBar = (
    <div
      ref={actionBarRef}
      data-gallery-chrome=""
      className={cn(
        "absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] z-10 flex items-center gap-1 rounded-control bg-black/55 px-1 py-0.5 shadow-lg backdrop-blur-sm",
        "transition-opacity duration-200",
        chromeHidden && "pointer-events-none opacity-0"
      )}
      inert={chromeHidden || undefined}
    >
      {!isMobile && current?.type === "image" && (
        <ZoomControls
          subscribeScale={subscribeScale}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onReset={handleZoomReset}
          className="mr-1"
        />
      )}
      {isMultiple && (
        <span className="pl-2.5 text-xs tabular-nums text-white/70">
          {currentIndex + 1} / {items.length}
        </span>
      )}
      {hasProcessedVariant && canDownload ? (
        <DownloadVariantsMenu onProcessed={handleDownloadProcessed} onOriginal={handleDownloadRaw}>
          <Button variant="ghost" size="icon" className="h-10 w-10 text-white hover:bg-white/20 rounded-full">
            <Download className="h-5 w-5" />
            <span className="sr-only">Download {current?.type}</span>
          </Button>
        </DownloadVariantsMenu>
      ) : (
        <>
          {canToggleRaw && (
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 text-white hover:bg-white/20 rounded-full"
              onClick={() => setRawMode((v) => !v)}
              aria-pressed={rawMode}
            >
              {rawMode ? <Eye className="h-5 w-5" /> : <CodeXml className="h-5 w-5" />}
              <span className="sr-only">{rawMode ? "Show rendered preview" : "Show raw source"}</span>
            </Button>
          )}
          {canDownload && (
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 text-white hover:bg-white/20 rounded-full"
              onClick={handleDownload}
            >
              {downloadDone ? <Check className="h-5 w-5" /> : <Download className="h-5 w-5" />}
              <span className="sr-only">{downloadDone ? "Download started" : "Download"}</span>
            </Button>
          )}
          {canCopy && (
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 text-white hover:bg-white/20 rounded-full"
              onClick={handleCopy}
            >
              {copyDone ? <Check className="h-5 w-5" /> : <Copy className="h-5 w-5" />}
              <span className="sr-only">{copyDone ? "Copied" : copyLabel}</span>
            </Button>
          )}
        </>
      )}
      {!isMobile && isMultiple && (
        <Button
          variant="ghost"
          size="icon"
          className="h-10 w-10 text-white hover:bg-white/20 rounded-full"
          onClick={() => setPanelOpen((v) => !v)}
        >
          {panelOpen ? <PanelRightClose className="h-5 w-5" /> : <PanelRightOpen className="h-5 w-5" />}
          <span className="sr-only">{panelOpen ? "Hide" : "Show"} preview panel</span>
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="h-10 w-10 text-white hover:bg-white/20 rounded-full"
        onClick={onClose}
      >
        <X className="h-5 w-5" />
        <span className="sr-only">Close</span>
      </Button>
    </div>
  )

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()} historyEntry={false}>
      {!current ? null : (
        <DialogContent
          data-media-gallery=""
          className={cn(
            "p-0 max-sm:p-0 max-sm:gap-0 overflow-hidden max-sm:overflow-hidden bg-black/95 border-none outline-none",
            isMobile ? "sm:max-w-[95vw] sm:h-[90dvh]" : "sm:max-w-[90vw] sm:h-[90dvh]"
          )}
          hideCloseButton
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus({ preventScroll: true })
          }}
          onEscapeKeyDown={(e) => {
            if (!document.fullscreenElement) return
            e.preventDefault()
            void document.exitFullscreen().catch(() => {})
          }}
        >
          <DialogTitle className="sr-only">{current.filename}</DialogTitle>
          <DialogDescription className="sr-only">
            {GALLERY_TYPE_LABELS[current.type]} {currentIndex + 1} of {items.length}
          </DialogDescription>

          <div className="relative flex h-full overflow-hidden">
            {inputModeTouch ? (
              <div ref={dismissWrapperRef} className="relative flex-1 min-w-0 min-h-0">
                {actionBar}

                <div
                  ref={setContainerNode}
                  className="absolute inset-0 overflow-hidden outline-none"
                  tabIndex={-1}
                  onTouchStart={handleTouchStart}
                  onTouchMove={handleTouchMove}
                  onTouchEnd={handleTouchEnd}
                  onClick={handleMobileTap}
                >
                  <div ref={setStripNode} className="flex h-full" style={{ willChange: "transform" }}>
                    {items.map((item, i) => (
                      <div
                        key={item.attachmentId}
                        className="shrink-0 relative"
                        style={{ width: containerWidth || "100%", height: "100%" }}
                      >
                        <GalleryMediaContent
                          current={item}
                          isActive={Math.abs(i - currentIndex) <= 1}
                          isCurrent={i === currentIndex}
                          zoomableRef={i === currentIndex && item.type === "image" ? zoomableRef : undefined}
                          onZoomChange={i === currentIndex && item.type === "image" ? handleZoomChange : undefined}
                          onScaleChange={i === currentIndex && item.type === "image" ? publishScale : undefined}
                          rawMode={i === currentIndex ? rawMode : false}
                          videoPlayer={i === currentIndex && item.type === "video" ? videoPlayerBindings : undefined}
                          audioPlayerRef={i === currentIndex && item.type === "audio" ? playerRef : undefined}
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {showFilenameBar && (
                  <div
                    className={cn(
                      "absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent p-4 pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pointer-events-none z-10",
                      "transition-opacity duration-200",
                      chromeHidden && "opacity-0"
                    )}
                    aria-hidden={chromeHidden || undefined}
                  >
                    <span className="text-sm text-white">{current.filename}</span>
                  </div>
                )}
              </div>
            ) : (
              <div
                className="relative flex-1 min-w-0 min-h-0 flex items-center justify-center"
                onMouseEnter={() => setShowArrows(true)}
                onMouseLeave={() => {
                  setShowArrows(false)
                  pointerOnChromeRef.current = false
                  scheduleChromeIdle()
                }}
                onPointerMove={handleMousePointerMove}
              >
                {actionBar}

                <div className="absolute inset-0">
                  <GalleryMediaContent
                    current={current}
                    zoomableRef={current.type === "image" ? zoomableRef : undefined}
                    onZoomChange={current.type === "image" ? handleZoomChange : undefined}
                    onScaleChange={current.type === "image" ? publishScale : undefined}
                    rawMode={rawMode}
                    videoPlayer={current.type === "video" ? videoPlayerBindings : undefined}
                    audioPlayerRef={current.type === "audio" ? playerRef : undefined}
                  />
                </div>

                {isMultiple && (
                  <>
                    <button
                      type="button"
                      className={cn(
                        "absolute left-2 top-1/2 -translate-y-1/2 z-10",
                        "h-10 w-10 rounded-full bg-black/50 flex items-center justify-center",
                        "text-white hover:bg-black/70 transition-opacity duration-200",
                        !hasPrev && "invisible",
                        showArrows && !chromeHidden ? "opacity-100" : "opacity-0 focus-visible:opacity-100",
                        chromeHidden && "pointer-events-none"
                      )}
                      data-gallery-chrome=""
                      inert={chromeHidden || undefined}
                      onClick={goPrev}
                      aria-label="Previous"
                    >
                      <ChevronLeft className="h-6 w-6" />
                    </button>
                    <button
                      type="button"
                      className={cn(
                        "absolute right-2 top-1/2 -translate-y-1/2 z-10",
                        "h-10 w-10 rounded-full bg-black/50 flex items-center justify-center",
                        "text-white hover:bg-black/70 transition-opacity duration-200",
                        !hasNext && "invisible",
                        showArrows && !chromeHidden ? "opacity-100" : "opacity-0 focus-visible:opacity-100",
                        chromeHidden && "pointer-events-none"
                      )}
                      data-gallery-chrome=""
                      inert={chromeHidden || undefined}
                      onClick={goNext}
                      aria-label="Next"
                    >
                      <ChevronRight className="h-6 w-6" />
                    </button>
                  </>
                )}

                {showFilenameBar && (
                  <div
                    className={cn(
                      "absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent p-4",
                      "transition-opacity duration-200",
                      chromeHidden && "opacity-0"
                    )}
                    aria-hidden={chromeHidden || undefined}
                  >
                    <span className="text-sm text-white">{current.filename}</span>
                  </div>
                )}
              </div>
            )}

            {!isMobile && isMultiple && panelOpen && (
              <div className="w-[140px] shrink-0 border-l border-white/10 bg-black/80 flex flex-col">
                <ScrollArea className="flex-1">
                  <TooltipProvider delayDuration={400}>
                    <div className="flex flex-col gap-1.5 p-2">
                      {items.map((item, i) => (
                        <Tooltip key={item.attachmentId}>
                          <TooltipTrigger asChild>
                            <button
                              ref={(el) => {
                                if (el) thumbnailRefs.current.set(i, el)
                                else thumbnailRefs.current.delete(i)
                              }}
                              type="button"
                              className={cn(
                                "relative w-full rounded-inline overflow-hidden border-2 transition-all",
                                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                                i === currentIndex
                                  ? "border-white opacity-100"
                                  : "border-transparent opacity-50 hover:opacity-80"
                              )}
                              onClick={() => goTo(i)}
                              aria-label={`View ${item.filename}`}
                              aria-current={i === currentIndex ? "true" : undefined}
                            >
                              <GalleryThumbnailContent item={item} />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent side="left" className="max-w-[260px] break-all">
                            {item.filename}
                          </TooltipContent>
                        </Tooltip>
                      ))}
                    </div>
                  </TooltipProvider>
                </ScrollArea>
              </div>
            )}
          </div>
        </DialogContent>
      )}
    </Dialog>
  )
}
