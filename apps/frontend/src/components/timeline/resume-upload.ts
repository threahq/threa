import { toast } from "sonner"
import { getUploadJobByAttachmentId, resumeUploadFromHandle, resumeUploadWithFile } from "@/lib/uploads/upload-manager"

let picker: HTMLInputElement | null = null
let pickHandler: ((file: File) => void) | null = null

function sharedPicker(): HTMLInputElement {
  if (!picker) {
    const input = document.createElement("input")
    input.type = "file"
    input.hidden = true
    input.addEventListener("change", () => {
      const file = input.files?.[0]
      input.value = ""
      input.remove()
      const handle = pickHandler
      pickHandler = null
      if (file && handle) handle(file)
    })
    input.addEventListener("cancel", () => {
      input.remove()
      pickHandler = null
    })
    picker = input
  }
  document.body.appendChild(picker)
  return picker
}

function openPicker(attachmentId: string, filename: string): void {
  const input = sharedPicker()
  pickHandler = (file) => {
    void resumeUploadWithFile(attachmentId, file).then((result) => {
      if (result === "mismatch")
        toast.error("That's a different file", { description: `Pick ${filename} to continue this upload.` })
    })
  }
  input.click()
}

export function pickFileToResume(attachmentId: string, filename: string): void {
  if (!getUploadJobByAttachmentId(attachmentId)?.hasFileHandle) {
    openPicker(attachmentId, filename)
    return
  }
  void resumeUploadFromHandle(attachmentId).then((result) => {
    if (result === "unavailable" && getUploadJobByAttachmentId(attachmentId)?.status === "needs_file") {
      openPicker(attachmentId, filename)
    }
  })
}

export const RESUME_TOOLTIP = "Upload paused. Pick the same file to continue."
