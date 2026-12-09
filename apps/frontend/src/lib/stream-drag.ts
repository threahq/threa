import { buildStreamLink } from "@/lib/stream-links"

export const STREAM_DRAG_TYPE = "application/x-threa-stream+json"

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }

const escapeHtml = (value: string) => value.replace(/[&<>"]/g, (char) => HTML_ESCAPES[char])

export function readStreamDrag(data: DataTransfer, workspaceId: string): string | null {
  try {
    const payload = JSON.parse(data.getData(STREAM_DRAG_TYPE)) as { workspaceId?: string; streamId?: string }
    return payload.workspaceId === workspaceId && payload.streamId ? payload.streamId : null
  } catch {
    return null
  }
}

function swallowUnclaimedDrop(event: globalThis.DragEvent) {
  if (event.defaultPrevented) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = "none"
}

function endMissedDropGuard(event: globalThis.DragEvent) {
  swallowUnclaimedDrop(event)
  setMissedDropGuard(false)
}

export function setMissedDropGuard(armed: boolean) {
  if (armed) {
    window.addEventListener("dragover", swallowUnclaimedDrop)
    window.addEventListener("drop", endMissedDropGuard)
    return
  }
  window.removeEventListener("dragover", swallowUnclaimedDrop)
  window.removeEventListener("drop", endMissedDropGuard)
}

export function writeStreamDrag(data: DataTransfer, workspaceId: string, streamId: string, label: string) {
  const link = buildStreamLink(workspaceId, streamId)
  data.setData(STREAM_DRAG_TYPE, JSON.stringify({ workspaceId, streamId }))
  data.setData("text/uri-list", link)
  data.setData("text/plain", link)
  data.setData("text/html", `<a href="${escapeHtml(link)}">${escapeHtml(label)}</a>`)
}

export function readDroppedUrl(data: DataTransfer | null | undefined): string | null {
  if (!data) return null
  const uriList = data.getData("text/uri-list")
  const first = uriList.split(/\r?\n/).find((line) => line.trim() && !line.startsWith("#"))
  const candidate = first?.trim() || data.getData("text/plain").trim()
  if (!candidate || /\s/.test(candidate)) return null
  return candidate
}
