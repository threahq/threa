import { toast } from "sonner"
import { attachmentsApi } from "@/api"

export function triggerDownload(url: string, filename: string): void {
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

export function downloadBlob(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob)
  triggerDownload(objectUrl, filename)
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000)
}

export async function downloadAttachment(
  workspaceId: string,
  attachmentId: string,
  filename: string,
  variant?: "raw" | "processed"
): Promise<boolean> {
  try {
    const url = await attachmentsApi.getDownloadUrl(workspaceId, attachmentId, { download: true, variant })
    triggerDownload(url, filename)
    return true
  } catch {
    toast.error("Failed to download file")
    return false
  }
}

export async function copyImage(url: string): Promise<boolean> {
  try {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const blob = await response.blob()

    if (!blob.type) throw new Error("Image has unknown MIME type")
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
    return true
  } catch {
    toast.error("Failed to copy image")
    return false
  }
}
