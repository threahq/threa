import { useEffect, useRef, useState } from "react"
import { ImageOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface GiphyImageProps {
  url: string
  title?: string
  className?: string
  width?: number
  height?: number
}

const MAX_RETRIES = 5
const RETRY_BASE_MS = 500
const FALLBACK_HEIGHT_CLASS = "h-48"

function withReloadParam(url: string, token: number): string {
  if (token === 0) return url
  try {
    const next = new URL(url)
    next.searchParams.set("_threaReload", String(token))
    return next.toString()
  } catch {
    return url
  }
}

export function GiphyImage({ url, title, className, width, height }: GiphyImageProps) {
  const hasDimensions = typeof width === "number" && typeof height === "number" && width > 0 && height > 0
  const [reloadToken, setReloadToken] = useState(0)
  const [retries, setRetries] = useState(0)
  const [failed, setFailed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  useEffect(() => {
    setReloadToken(0)
    setRetries(0)
    setFailed(false)
    return clearTimer
  }, [url])

  useEffect(() => {
    if (!failed) return
    const onOnline = () => {
      clearTimer()
      setFailed(false)
      setRetries(0)
      setReloadToken((token) => token + 1)
    }
    window.addEventListener("online", onOnline)
    return () => window.removeEventListener("online", onOnline)
  }, [failed])

  const handleError = () => {
    if (retries >= MAX_RETRIES) {
      setFailed(true)
      return
    }
    const delay = RETRY_BASE_MS * 2 ** retries
    clearTimer()
    timerRef.current = setTimeout(() => {
      setRetries((current) => current + 1)
      setReloadToken((token) => token + 1)
    }, delay)
  }

  const handleRetryClick = () => {
    clearTimer()
    setFailed(false)
    setRetries(0)
    setReloadToken((token) => token + 1)
  }

  if (failed) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleRetryClick}
        className={cn("h-auto gap-2 px-3 py-2 text-xs font-normal text-muted-foreground", className)}
        data-type="giphy-embed"
      >
        <ImageOff className="h-4 w-4 shrink-0" />
        <span>Couldn&apos;t load GIF — tap to retry</span>
      </Button>
    )
  }

  return (
    <span className={cn("relative inline-block max-w-full align-bottom", className)} data-type="giphy-embed">
      <img
        key={reloadToken}
        src={withReloadParam(url, reloadToken)}
        alt={title || "GIF"}
        loading="lazy"
        width={hasDimensions ? width : undefined}
        height={hasDimensions ? height : undefined}
        onError={handleError}
        className={cn(
          "block w-auto max-w-full rounded-item",
          hasDimensions ? "max-h-64" : `${FALLBACK_HEIGHT_CLASS} object-contain`
        )}
        style={hasDimensions ? { aspectRatio: `${width} / ${height}` } : undefined}
      />
      <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-black/55 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-white/85 backdrop-blur-sm">
        GIPHY
      </span>
    </span>
  )
}
