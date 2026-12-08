import { createContext, useContext, useState, useCallback, useMemo, type ReactNode } from "react"

interface LinkPreviewContextValue {
  hoveredLinkUrl: string | null
  setHoveredLinkUrl: (url: string | null) => void
  /** False in end-to-end encrypted streams: asking the server for a link's icon would reveal its host. */
  siteIcons: boolean
}

const LinkPreviewContext = createContext<LinkPreviewContextValue | null>(null)

export function useLinkPreviewContext() {
  return useContext(LinkPreviewContext)
}

export function LinkPreviewProvider({
  stream,
  children,
}: {
  stream: { e2eEnabled?: boolean } | undefined
  children: ReactNode
}) {
  const [hoveredLinkUrl, setHoveredLinkUrl] = useState<string | null>(null)
  const siteIcons = stream !== undefined && stream.e2eEnabled !== true

  const handleSetHoveredUrl = useCallback((url: string | null) => {
    setHoveredLinkUrl(url)
  }, [])

  const value = useMemo(
    () => ({ hoveredLinkUrl, setHoveredLinkUrl: handleSetHoveredUrl, siteIcons }),
    [hoveredLinkUrl, handleSetHoveredUrl, siteIcons]
  )

  return <LinkPreviewContext.Provider value={value}>{children}</LinkPreviewContext.Provider>
}
