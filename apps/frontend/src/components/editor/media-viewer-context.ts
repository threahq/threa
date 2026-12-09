import { createContext, useContext } from "react"

export interface MediaViewer {
  open: (attachmentId: string) => void
  readOnly: boolean
}

export const MediaViewerContext = createContext<MediaViewer | null>(null)

export function useMediaViewer(): MediaViewer | null {
  return useContext(MediaViewerContext)
}
