import {
  useState,
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type TouchEvent,
} from "react"
import { Check, Copy, Download } from "@/components/icons"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { attachmentsApi, attachmentContentUrl } from "@/api"
import { cn } from "@/lib/utils"
import { downloadAttachment, copyImage } from "@/lib/image-utils"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { useLongPress } from "@/hooks/use-long-press"
import { Surface, surfaceVariants } from "@/components/ui/surface"

const THUMBNAIL_HEIGHT = 128
const THUMBNAIL_MAX_WIDTH = 320

export function thumbnailBox(width?: number, height?: number): { width: number; height: number } {
  if (!width || !height || height <= 0) {
    return { width: THUMBNAIL_HEIGHT, height: THUMBNAIL_HEIGHT }
  }
  const scaled = Math.round((THUMBNAIL_HEIGHT * width) / height)
  return { width: Math.min(Math.max(scaled, 1), THUMBNAIL_MAX_WIDTH), height: THUMBNAIL_HEIGHT }
}

const SINGLE_IMAGE_MAX_WIDTH = 400
const SINGLE_IMAGE_MAX_HEIGHT = 320
const SINGLE_IMAGE_MIN_SIDE = 48

export function imageTileStyle(width: number | undefined, height: number | undefined, single: boolean): CSSProperties {
  if (!single || !width || !height) return thumbnailBox(width, height)
  const scale = Math.min(1, SINGLE_IMAGE_MAX_WIDTH / width, SINGLE_IMAGE_MAX_HEIGHT / height)
  const boxWidth = Math.max(Math.round(width * scale), SINGLE_IMAGE_MIN_SIDE)
  const boxHeight = Math.max(Math.round(height * scale), SINGLE_IMAGE_MIN_SIDE)
  return {
    width: boxWidth,
    maxWidth: "100%",
    minHeight: SINGLE_IMAGE_MIN_SIDE,
    aspectRatio: `${boxWidth} / ${boxHeight}`,
  }
}

function ImageActionDrawer({
  open,
  onOpenChange,
  filename,
  workspaceId,
  attachmentId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  filename: string
  workspaceId: string
  attachmentId: string
}) {
  const [downloadDone, setDownloadDone] = useState(false)
  const [copyDone, setCopyDone] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (open) {
      setDownloadDone(false)
      setCopyDone(false)
    }
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    }
  }, [open])

  const handleDownload = useCallback(async () => {
    const ok = await downloadAttachment(workspaceId, attachmentId, filename)
    if (!ok) {
      onOpenChange(false)
      return
    }
    setDownloadDone(true)
    closeTimerRef.current = setTimeout(() => onOpenChange(false), 700)
  }, [workspaceId, attachmentId, filename, onOpenChange])

  const handleCopy = useCallback(async () => {
    try {
      const url = await attachmentsApi.getDownloadUrl(workspaceId, attachmentId)
      const ok = await copyImage(url)
      if (!ok) {
        onOpenChange(false)
        return
      }
      setCopyDone(true)
      closeTimerRef.current = setTimeout(() => onOpenChange(false), 700)
    } catch {
      onOpenChange(false)
    }
  }, [workspaceId, attachmentId, onOpenChange])

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[85dvh]">
        <DrawerTitle className="sr-only">Image actions</DrawerTitle>
        <div className="px-4 pt-1 pb-3">
          <Surface kind="sunken" className="px-3.5 py-2.5">
            <p className="text-sm text-foreground/80 truncate">{filename}</p>
          </Surface>
        </div>
        <div className="px-2 pb-[max(12px,env(safe-area-inset-bottom))]">
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-control px-3 py-2.5 text-left text-sm active:bg-muted/80 transition-colors"
            onClick={handleDownload}
          >
            {downloadDone ? (
              <Check className="h-[18px] w-[18px] text-primary shrink-0" />
            ) : (
              <Download className="h-[18px] w-[18px] text-muted-foreground shrink-0" />
            )}
            <span>{downloadDone ? "Download started" : "Save image"}</span>
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-control px-3 py-2.5 text-left text-sm active:bg-muted/80 transition-colors"
            onClick={handleCopy}
          >
            {copyDone ? (
              <Check className="h-[18px] w-[18px] text-primary shrink-0" />
            ) : (
              <Copy className="h-[18px] w-[18px] text-muted-foreground shrink-0" />
            )}
            <span>{copyDone ? "Copied" : "Copy image"}</span>
          </button>
        </div>
      </DrawerContent>
    </Drawer>
  )
}

interface ImageLongPressOptions {
  workspaceId: string
  attachmentId: string
  filename: string
  enabled: boolean
}

export function useImageLongPressDrawer({ workspaceId, attachmentId, filename, enabled }: ImageLongPressOptions): {
  isPressed: boolean
  handlers: Partial<ReturnType<typeof useLongPress>["handlers"]>
  drawer: ReactNode
} {
  const [open, setOpen] = useState(false)
  const touchCapable = useTouchCapable()
  const active = touchCapable && enabled
  const openDrawer = useCallback(() => setOpen(true), [])
  const longPress = useLongPress({ onLongPress: openDrawer, enabled: active })

  if (!active) return { isPressed: false, handlers: {}, drawer: null }

  return {
    isPressed: longPress.isPressed,
    handlers: {
      ...longPress.handlers,
      onTouchStart: (e: TouchEvent) => {
        e.stopPropagation()
        longPress.handlers.onTouchStart(e)
      },
      onContextMenu: (e: MouseEvent) => {
        e.stopPropagation()
        longPress.handlers.onContextMenu(e)
      },
    },
    drawer: (
      <ImageActionDrawer
        open={open}
        onOpenChange={setOpen}
        filename={filename}
        workspaceId={workspaceId}
        attachmentId={attachmentId}
      />
    ),
  }
}

export function useThumbnailLoadState() {
  const [decoded, setDecoded] = useState(false)
  const [error, setError] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)

  const retryLoad = useCallback(() => {
    setError(false)
    setDecoded(false)
    setRetryNonce((n) => n + 1)
  }, [])
  useEffect(() => {
    if (!error) return
    window.addEventListener("online", retryLoad)
    return () => window.removeEventListener("online", retryLoad)
  }, [error, retryLoad])

  const markDecoded = useCallback(() => setDecoded(true), [])
  const markError = useCallback(() => setError(true), [])

  return { decoded, error, retryNonce, retryLoad, markDecoded, markError }
}

export function ThumbnailImg({
  src,
  alt,
  load,
  className,
}: {
  src: string
  alt: string
  load: ReturnType<typeof useThumbnailLoadState>
  className?: string
}) {
  return (
    <img
      key={load.retryNonce}
      ref={(node) => {
        if (node?.complete && node.naturalWidth > 0) load.markDecoded()
      }}
      src={src}
      alt={alt}
      onLoad={load.markDecoded}
      onError={load.markError}
      className={cn(
        "absolute inset-0 h-full w-full object-cover transition-opacity duration-300",
        load.decoded ? "opacity-100" : "opacity-0",
        className
      )}
    />
  )
}

interface InlineAttachmentImageProps {
  workspaceId: string
  attachmentId: string
  filename: string
  width?: number
  height?: number
  single: boolean
  onOpen: (attachmentId: string, metaKey: boolean) => void
}

export function InlineAttachmentImage({
  workspaceId,
  attachmentId,
  filename,
  width,
  height,
  single,
  onOpen,
}: InlineAttachmentImageProps) {
  const thumbnailUrl = attachmentContentUrl(workspaceId, attachmentId, { variant: "thumbnail" })
  const load = useThumbnailLoadState()
  const longPress = useImageLongPressDrawer({ workspaceId, attachmentId, filename, enabled: true })
  const tileStyle = imageTileStyle(width, height, single)
  const boxClass = cn(
    surfaceVariants({ kind: "media" }),
    "relative inline-block align-top overflow-hidden my-1",
    "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
  )

  if (load.error) {
    return (
      <button
        type="button"
        onClick={load.retryLoad}
        aria-label={`${filename} — failed to load, retry`}
        style={tileStyle}
        className={cn(boxClass, "p-2 text-xs text-muted-foreground hover:bg-muted")}
      >
        Failed to load image — tap to retry
      </button>
    )
  }

  return (
    <>
      <button
        type="button"
        aria-label={filename}
        onClick={(e) => onOpen(attachmentId, e.metaKey || e.ctrlKey)}
        {...longPress.handlers}
        style={tileStyle}
        className={cn(
          boxClass,
          "cursor-pointer transition-all hover:outline-foreground/20 hover:shadow-xs",
          longPress.isPressed && "opacity-70 transition-opacity duration-100"
        )}
      >
        {!load.decoded && <span className="absolute inset-0 animate-pulse bg-muted" />}
        <ThumbnailImg
          src={thumbnailUrl}
          alt={filename}
          load={load}
          className={single ? "object-scale-down" : undefined}
        />
      </button>
      {longPress.drawer}
    </>
  )
}
