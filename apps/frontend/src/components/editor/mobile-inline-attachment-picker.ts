import type { ChangeEvent } from "react"

interface HandleMobileInlineAttachmentPickerOptions {
  event: ChangeEvent<HTMLInputElement>
  isMobile: boolean
  inlineEnabled: boolean
  forceInline?: boolean
  insertFiles: (files: File[]) => boolean
  fallback: (event: ChangeEvent<HTMLInputElement>) => void
}

export function handleMobileInlineAttachmentPicker({
  event,
  isMobile,
  inlineEnabled,
  forceInline = false,
  insertFiles,
  fallback,
}: HandleMobileInlineAttachmentPickerOptions): void {
  const files = Array.from(event.target.files ?? [])
  const inline = forceInline || (isMobile && inlineEnabled)
  if (!inline || files.length === 0 || !insertFiles(files)) {
    fallback(event)
    return
  }
  event.target.value = ""
}
