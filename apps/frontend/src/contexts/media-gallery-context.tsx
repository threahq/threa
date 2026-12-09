import { createContext, useContext, useCallback, useMemo, type ReactNode } from "react"
import { useSearchParams } from "react-router-dom"
import { useCoverClose } from "@/hooks/use-cover-close"
import { MEDIA_COVER } from "@/lib/covers"
import { useLatest } from "@/hooks/use-latest"

interface MediaGalleryContextValue {
  mediaAttachmentId: string | null
  openMedia: (attachmentId: string) => void
  closeMedia: () => void
}

const MediaGalleryContext = createContext<MediaGalleryContextValue | null>(null)

interface MediaGalleryProviderProps {
  children: ReactNode
}

export function MediaGalleryProvider({ children }: MediaGalleryProviderProps) {
  const [searchParams, setSearchParams] = useSearchParams()

  const mediaAttachmentId = useMemo(() => {
    return searchParams.get("media")
  }, [searchParams])

  const close = useCoverClose(MEDIA_COVER)
  const latest = useLatest({ searchParams, setSearchParams, close })

  const openMedia = useCallback(
    (attachmentId: string) => {
      const { searchParams, setSearchParams } = latest()
      const isNavigatingItems = searchParams.get("media") !== null
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.set("media", attachmentId)
          return next
        },
        { replace: isNavigatingItems }
      )
    },
    [latest]
  )

  const closeMedia = useCallback(() => latest().close(), [latest])

  const value = useMemo<MediaGalleryContextValue>(
    () => ({
      mediaAttachmentId,
      openMedia,
      closeMedia,
    }),
    [mediaAttachmentId, openMedia, closeMedia]
  )

  return <MediaGalleryContext.Provider value={value}>{children}</MediaGalleryContext.Provider>
}

export function useMediaGallery(): MediaGalleryContextValue {
  const context = useContext(MediaGalleryContext)
  if (!context) {
    throw new Error("useMediaGallery must be used within a MediaGalleryProvider")
  }
  return context
}
