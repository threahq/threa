import {
  Archive,
  Code,
  File,
  FileSpreadsheet,
  FileText,
  Headphones,
  Image,
  Presentation,
  Video,
} from "@/components/icons"
import type { ComponentType } from "react"
import { ATTACHMENT_CATEGORIES, type AttachmentCategory } from "@threahq/types"

export interface CategoryMeta {
  label: string
  icon: ComponentType<{ className?: string }>
}

export const CATEGORY_META: Record<AttachmentCategory, CategoryMeta> = {
  image: { label: "Images", icon: Image },
  video: { label: "Videos", icon: Video },
  audio: { label: "Audio", icon: Headphones },
  pdf: { label: "PDFs", icon: FileText },
  doc: { label: "Documents", icon: FileText },
  sheet: { label: "Sheets", icon: FileSpreadsheet },
  slide: { label: "Slides", icon: Presentation },
  code: { label: "Code", icon: Code },
  archive: { label: "Archives", icon: Archive },
  other: { label: "Other", icon: File },
}

export const CATEGORY_OPTIONS: Array<{ value: AttachmentCategory; label: string }> = ATTACHMENT_CATEGORIES.map(
  (value) => ({ value, label: CATEGORY_META[value].label })
)
