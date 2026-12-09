import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react"
import { TopbarLoadingIndicator } from "@/components/layout/topbar-loading-indicator"
import { fitContain, useZoomPan } from "@/hooks/use-zoom-pan"
import { cn } from "@/lib/utils"

export interface ZoomableImageHandle {
  reset: () => void
  zoomIn: () => void
  zoomOut: () => void
}

interface ZoomableImageProps {
  src: string
  alt: string
  posterSrc?: string
  onZoomChange?: (zoomed: boolean) => void
  onScaleChange?: (scale: number) => void
}

export const ZoomableImage = forwardRef<ZoomableImageHandle, ZoomableImageProps>(function ZoomableImage(
  { src, alt, posterSrc, onZoomChange, onScaleChange },
  ref
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const decoded = loadedSrc === src

  const [containerSize, setContainerSize] = useState({ w: 0, h: 0 })
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(null)

  useEffect(() => {
    setNaturalDims(null)
  }, [src])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const measure = () => setContainerSize({ w: container.clientWidth, h: container.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(container)
    return () => ro.disconnect()
  }, [])

  const rendered =
    naturalDims && containerSize.w > 0 && containerSize.h > 0
      ? fitContain(naturalDims.w, naturalDims.h, containerSize.w, containerSize.h)
      : null

  const imageBoxStyle: React.CSSProperties = rendered
    ? { position: "absolute", inset: 0, margin: "auto", width: rendered.w, height: rendered.h }
    : { position: "absolute", inset: 0, width: "100%", height: "100%" }

  const captureNatural = (img: HTMLImageElement) => {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalDims({ w: img.naturalWidth, h: img.naturalHeight })
    }
  }

  const { isZoomed, zoomIn, zoomOut, reset } = useZoomPan({
    containerRef,
    contentRef: imgRef,
    onZoomChange,
    onScaleChange,
  })

  useImperativeHandle(
    ref,
    () => ({
      reset: () => reset({ transition: true }),
      zoomIn,
      zoomOut,
    }),
    [reset, zoomIn, zoomOut]
  )

  const shimmerStyle: React.CSSProperties = rendered
    ? {
        top: (containerSize.h - rendered.h) / 2,
        left: (containerSize.w - rendered.w) / 2,
        width: rendered.w,
      }
    : { top: 0, left: 0, right: 0 }

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 flex items-center justify-center overflow-hidden"
      style={{
        touchAction: "none",
        cursor: isZoomed ? "grab" : "default",
        userSelect: "none",
      }}
    >
      {posterSrc && (
        <img
          src={posterSrc}
          alt=""
          aria-hidden
          className={cn(
            "pointer-events-none absolute object-contain select-none transition-opacity duration-200",
            decoded ? "opacity-0" : "opacity-100"
          )}
          style={imageBoxStyle}
          onLoad={(event) => captureNatural(event.currentTarget)}
          draggable={false}
        />
      )}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        onLoad={(event) => {
          captureNatural(event.currentTarget)
          setLoadedSrc(src)
        }}
        className={cn(
          "object-contain select-none transition-opacity duration-200",
          decoded ? "opacity-100" : "opacity-0"
        )}
        draggable={false}
        style={{ ...imageBoxStyle, willChange: "transform" }}
      />
      <div className="pointer-events-none absolute" style={shimmerStyle}>
        <TopbarLoadingIndicator visible={!decoded} className="bottom-auto top-0" />
      </div>
    </div>
  )
})
