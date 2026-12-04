import { toast } from "sonner"
import { resumeUploadWithFile } from "@/lib/uploads/upload-manager"

let picker: HTMLInputElement | null = null
let pickHandler: ((file: File) => void) | null = null

function sharedPicker(): HTMLInputElement {
  if (picker) return picker
  const input = document.createElement("input")
  input.type = "file"
  input.hidden = true
  input.addEventListener("change", () => {
    const file = input.files?.[0]
    input.value = ""
    const handle = pickHandler
    pickHandler = null
    if (file && handle) handle(file)
  })
  document.body.appendChild(input)
  picker = input
  return input
}

/** Opens the system file picker; the picked file continues a paused upload only if it is the same file. */
export function pickFileToResume(attachmentId: string, filename: string): void {
  const input = sharedPicker()
  pickHandler = (file) => {
    void resumeUploadWithFile(attachmentId, file).then((result) => {
      if (result === "mismatch")
        toast.error("That's a different file", { description: `Pick ${filename} to continue this upload.` })
    })
  }
  input.click()
}

export const RESUME_TOOLTIP = "Upload paused. Pick the same file to continue."
