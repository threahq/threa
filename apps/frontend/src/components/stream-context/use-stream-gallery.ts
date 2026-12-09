import { useCallback, useMemo, useRef } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"

export function useStreamGallery(): {
  selectedKey: string | null
  openGallery: (key: string) => void
  closeGallery: () => void
} {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()

  const selectedKey = useMemo(() => searchParams.get("smedia"), [searchParams])

  const pushedOnOpenRef = useRef(false)

  const openGallery = useCallback(
    (key: string) => {
      const isNavigatingItems = searchParams.get("smedia") !== null
      if (!isNavigatingItems) pushedOnOpenRef.current = true
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.set("smedia", key)
          return next
        },
        { replace: isNavigatingItems }
      )
    },
    [searchParams, setSearchParams]
  )

  const closeGallery = useCallback(() => {
    if (pushedOnOpenRef.current) {
      pushedOnOpenRef.current = false
      navigate(-1)
      return
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete("smedia")
        return next
      },
      { replace: true }
    )
  }, [navigate, setSearchParams])

  return useMemo(() => ({ selectedKey, openGallery, closeGallery }), [selectedKey, openGallery, closeGallery])
}
