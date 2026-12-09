import type { AttachmentSummary } from "@threahq/types"

export function attachmentPendingState(
  a: Pick<AttachmentSummary, "safetyStatus" | "uploadStatus">
): "uploading" | "scanning" | "failed" | "blocked" | null {
  if (a.safetyStatus === "quarantined") return "blocked"
  if (a.uploadStatus === "failed" || a.uploadStatus === "abandoned") return "failed"
  if (a.safetyStatus === "pending_upload") return "uploading"
  if (a.safetyStatus === "pending_scan") return "scanning"
  return null
}

export const PENDING_STATE_LABELS = {
  uploading: "Uploading…",
  scanning: "Scanning…",
  failed: "Upload failed",
  paused: "Upload paused",
  blocked: "Blocked by malware scan",
} as const
