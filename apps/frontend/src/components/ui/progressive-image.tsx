import { useState } from "react"
import { cn } from "@/lib/utils"

export interface ProgressiveImageProps {
  src: string | null
  posterSrc?: string | null
  alt: string
  imgClassName?: string
}

export function ProgressiveImage({ src, posterSrc, alt, imgClassName }: ProgressiveImageProps) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const decoded = !!src && loadedSrc === src

  if (!posterSrc) {
    if (!src) return null
    return (
      <img
        src={src}
        alt={alt}
        onLoad={() => setLoadedSrc(src)}
        className={cn("object-contain", imgClassName)}
        draggable={false}
      />
    )
  }

  return (
    <div className="relative inline-block">
      <img
        src={posterSrc}
        alt={src ? "" : alt}
        aria-hidden={src ? true : undefined}
        className={cn(
          "block object-contain transition-opacity duration-200",
          decoded ? "opacity-0" : "opacity-100",
          imgClassName
        )}
        draggable={false}
      />
      {src && (
        <img
          src={src}
          alt={alt}
          onLoad={() => setLoadedSrc(src)}
          className={cn(
            "absolute inset-0 h-full w-full object-contain transition-opacity duration-200",
            decoded ? "opacity-100" : "opacity-0"
          )}
          draggable={false}
        />
      )}
    </div>
  )
}
