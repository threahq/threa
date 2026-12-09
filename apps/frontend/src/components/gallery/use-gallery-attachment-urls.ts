import { useEffect, useState } from "react"
import { attachmentsApi } from "@/api"

export type GalleryUrlKind = "video" | "document" | null

export async function resolveVideoUrl(
  workspaceId: string,
  attachmentId: string,
  options?: { fresh?: boolean }
): Promise<string> {
  try {
    return await attachmentsApi.getDownloadUrl(workspaceId, attachmentId, { variant: "processed", ...options })
  } catch {
    return attachmentsApi.getDownloadUrl(workspaceId, attachmentId, options)
  }
}

export function useGalleryAttachmentUrls(
  workspaceId: string,
  selectedId: string | null,
  kind: GalleryUrlKind
): Map<string, string> {
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  if (!selectedId && urls.size > 0) setUrls(new Map())

  useEffect(() => {
    if (!selectedId || !kind || urls.has(selectedId)) return
    const id = selectedId

    let mounted = true
    const store = (url: string) => {
      if (!mounted) return
      setUrls((prev) => {
        const next = new Map(prev)
        next.set(id, url)
        return next
      })
    }

    async function resolve() {
      try {
        if (kind === "video") {
          store(await resolveVideoUrl(workspaceId, id))
        } else {
          store(await attachmentsApi.getDownloadUrl(workspaceId, id))
        }
      } catch {
        console.error("Failed to resolve gallery attachment URL")
      }
    }

    resolve()
    return () => {
      mounted = false
    }
  }, [workspaceId, selectedId, kind, urls])

  return urls
}
