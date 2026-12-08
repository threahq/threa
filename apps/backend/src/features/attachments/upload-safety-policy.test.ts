import { describe, expect, it, mock } from "bun:test"
import { AttachmentSafetyStatuses } from "@threahq/types"
import { createMalwareScanner, isAttachmentSafeForSharing, storedContentType } from "./upload-safety-policy"

describe("attachment sharing safety", () => {
  it("allows clean and E2E-unscanned attachments, blocks pending and quarantined", () => {
    expect(isAttachmentSafeForSharing(AttachmentSafetyStatuses.CLEAN)).toBe(true)
    // E2E ciphertext is unscannable but it's the owner's own bytes — downloadable.
    expect(isAttachmentSafeForSharing(AttachmentSafetyStatuses.E2E_UNSCANNED)).toBe(true)
    expect(isAttachmentSafeForSharing(AttachmentSafetyStatuses.PENDING_SCAN)).toBe(false)
    expect(isAttachmentSafeForSharing(AttachmentSafetyStatuses.QUARANTINED)).toBe(false)
  })
})

describe("storedContentType", () => {
  it("should keep media and PDF types and store everything else as a plain download", () => {
    const declared = [
      "video/mp4",
      "audio/mpeg",
      "image/png",
      "application/pdf",
      "Video/MP4; codecs=avc1",
      "text/html",
      "TEXT/HTML; charset=utf-8",
      "application/xhtml+xml",
      "image/svg+xml",
      "text/plain",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ]
    expect(declared.map(storedContentType)).toEqual([
      "video/mp4",
      "audio/mpeg",
      "image/png",
      "application/pdf",
      "video/mp4",
      "application/octet-stream",
      "application/octet-stream",
      "application/octet-stream",
      "application/octet-stream",
      "application/octet-stream",
      "application/octet-stream",
    ])
  })
})

describe("createMalwareScanner", () => {
  it("quarantines EICAR signature matches", async () => {
    const scanner = createMalwareScanner(
      {
        getObjectRange: mock(() => Promise.resolve(Buffer.from("X5O!P%@AP test"))),
      } as any,
      {
        malwareScanEnabled: true,
      }
    )

    const result = await scanner.scan({
      storagePath: "ws_1/attach_1/suspicious.txt",
      filename: "suspicious.txt",
      mimeType: "text/plain",
    })

    expect(result).toEqual({
      status: AttachmentSafetyStatuses.QUARANTINED,
      reason: "signature_match",
    })
  })
})
