import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { AttachmentSafetyStatuses } from "@threahq/types"
import * as db from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { AttachmentRepository, type Attachment } from "./repository"
import { AttachmentReferenceRepository } from "./reference-repository"
import { AttachmentExtractionRepository } from "./extraction-repository"
import { AttachmentUploadRepository } from "./upload-repository"
import { VideoStoryboardRepository } from "./storyboard"
import {
  AttachmentService,
  buildUploadParams,
  e2eUploadFlagSchema,
  E2E_PLACEHOLDER_FILENAME,
  E2E_PLACEHOLDER_MIME_TYPE,
  type UploadedFileFacts,
} from "./service"

function makeAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: "attach_1",
    workspaceId: "ws_1",
    streamId: "stream_origin",
    messageId: "msg_origin",
    uploadedBy: "usr_1",
    filename: "f.png",
    mimeType: "image/png",
    sizeBytes: 1,
    storageProvider: "s3",
    storagePath: "k",
    processingStatus: "completed",
    safetyStatus: AttachmentSafetyStatuses.CLEAN,
    e2eOnly: false,
    thumbnailStoragePath: null,
    width: null,
    height: null,
    normalizedAudioStoragePath: null,
    durationMs: null,
    waveform: null,
    createdAt: new Date(),
    ...overrides,
  }
}

function createService() {
  const storage = {
    getObjectSize: mock(async () => 0),
    getSignedDownloadUrl: mock(async () => "https://example.com/file"),
    copyObject: mock(async () => {}),
    delete: mock(async () => {}),
  } as any

  const malwareScanner = {
    scan: mock(async () => ({ status: AttachmentSafetyStatuses.CLEAN })),
  } as any

  return {
    service: new AttachmentService({} as any, storage, malwareScanner),
    storage,
    malwareScanner,
  }
}

describe("AttachmentService", () => {
  afterEach(() => {
    mock.restore()
  })

  it("deletes attachment metadata in transaction before deleting S3 object", async () => {
    const steps: string[] = []
    spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, callback: (client: any) => Promise<any>) => {
      steps.push("transaction:start")
      const result = await callback({})
      steps.push("transaction:end")
      return result
    }) as any)

    spyOn(AttachmentRepository, "findByIdForUpdate").mockImplementation(async () => {
      steps.push("attachment:lock")
      return {
        id: "attach_1",
        workspaceId: "ws_1",
        streamId: null,
        messageId: null,
        uploadedBy: "usr_1",
        filename: "unsafe.exe",
        mimeType: "application/octet-stream",
        sizeBytes: 10,
        storageProvider: "s3",
        storagePath: "ws_1/attach_1/unsafe.exe",
        processingStatus: "pending",
        safetyStatus: "quarantined",
        createdAt: new Date(),
      } as any
    })
    spyOn(AttachmentExtractionRepository, "deleteByAttachmentId").mockImplementation(async () => {
      steps.push("extraction:delete")
      return true
    })
    spyOn(AttachmentUploadRepository, "deleteByAttachmentId").mockImplementation(async () => {
      steps.push("upload:delete")
      return null
    })
    spyOn(AttachmentRepository, "deletePersonaBindings").mockImplementation(async () => {
      steps.push("persona:unbind")
    })
    spyOn(VideoStoryboardRepository, "deleteByAttachmentId").mockImplementation(async () => {
      steps.push("storyboard:delete")
    })
    spyOn(AttachmentRepository, "delete").mockImplementation(async () => {
      steps.push("attachment:delete")
      return true
    })

    const { service, storage } = createService()
    storage.delete = mock(async () => {
      steps.push("storage:delete")
    })

    const deleted = await service.delete("ws_1", "attach_1")

    expect(deleted).toBe(true)
    expect(steps).toEqual([
      "transaction:start",
      "attachment:lock",
      "extraction:delete",
      "upload:delete",
      "persona:unbind",
      "storyboard:delete",
      "attachment:delete",
      "transaction:end",
      "storage:delete",
    ])
  })

  it("cascades a delete to the file's persona context-attachment binding (INV-1, no FKs)", async () => {
    spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, callback: (client: any) => Promise<any>) =>
      callback({})) as any)
    spyOn(AttachmentRepository, "findByIdForUpdate").mockResolvedValue(
      makeAttachment({ streamId: null, messageId: null })
    )
    const extraction = spyOn(AttachmentExtractionRepository, "deleteByAttachmentId").mockResolvedValue(true)
    const upload = spyOn(AttachmentUploadRepository, "deleteByAttachmentId").mockResolvedValue(undefined as never)
    const unbind = spyOn(AttachmentRepository, "deletePersonaBindings").mockResolvedValue(undefined as never)
    const storyboard = spyOn(VideoStoryboardRepository, "deleteByAttachmentId").mockResolvedValue(undefined)
    spyOn(AttachmentRepository, "delete").mockResolvedValue(true)

    const { service } = createService()
    const deleted = await service.delete("ws_1", "attach_1")

    expect({
      deleted,
      extractionDeletes: extraction.mock.calls.map((call) => call.slice(1)),
      uploadDeletes: upload.mock.calls.map((call) => call.slice(1)),
      personaUnbinds: unbind.mock.calls.map((call) => call.slice(1)),
      storyboardDeletes: storyboard.mock.calls.map((call) => call.slice(1)),
    }).toEqual({
      deleted: true,
      extractionDeletes: [["ws_1", "attach_1"]],
      uploadDeletes: [["ws_1", "attach_1"]],
      personaUnbinds: [["ws_1", "attach_1"]],
      storyboardDeletes: [["ws_1", "attach_1"]],
    })
  })

  describe("deleteIfUnbound", () => {
    it("deletes the file (and its extraction/upload/persona rows + S3 object) when still unbound", async () => {
      spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, callback: (client: any) => Promise<any>) =>
        callback({})) as any)
      const conditionalDelete = spyOn(AttachmentRepository, "deleteIfUnbound").mockResolvedValue("ws_1/attach_1/f")
      const extraction = spyOn(AttachmentExtractionRepository, "deleteByAttachmentId").mockResolvedValue(true)
      const upload = spyOn(AttachmentUploadRepository, "deleteByAttachmentId").mockResolvedValue(undefined as never)
      const unbind = spyOn(AttachmentRepository, "deletePersonaBindings").mockResolvedValue(undefined as never)
      const storyboard = spyOn(VideoStoryboardRepository, "deleteByAttachmentId").mockResolvedValue(undefined)

      const { service, storage } = createService()
      const result = await service.deleteIfUnbound("ws_1", "attach_1")

      expect({
        result,
        conditionalDeletes: conditionalDelete.mock.calls.map((call) => call.slice(1)),
        extractionDeletes: extraction.mock.calls.map((call) => call.slice(1)),
        uploadDeletes: upload.mock.calls.map((call) => call.slice(1)),
        personaUnbinds: unbind.mock.calls.map((call) => call.slice(1)),
        storyboardDeletes: storyboard.mock.calls.map((call) => call.slice(1)),
        storageDeletes: storage.delete.mock.calls,
      }).toEqual({
        result: { deleted: true },
        conditionalDeletes: [["ws_1", "attach_1"]],
        extractionDeletes: [["ws_1", "attach_1"]],
        uploadDeletes: [["ws_1", "attach_1"]],
        personaUnbinds: [["ws_1", "attach_1"]],
        storyboardDeletes: [["ws_1", "attach_1"]],
        storageDeletes: [["ws_1/attach_1/f"]],
      })
    })

    it("leaves the bytes and rows intact when a message claimed the file (conditional delete no-ops)", async () => {
      spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, callback: (client: any) => Promise<any>) =>
        callback({})) as any)
      // The race-safe DELETE matched no row: message_id/stream_id got set first.
      spyOn(AttachmentRepository, "deleteIfUnbound").mockResolvedValue(null)
      const extraction = spyOn(AttachmentExtractionRepository, "deleteByAttachmentId").mockResolvedValue(true)
      const unbind = spyOn(AttachmentRepository, "deletePersonaBindings").mockResolvedValue(undefined as never)

      const { service, storage } = createService()
      const result = await service.deleteIfUnbound("ws_1", "attach_1")

      expect(result).toEqual({ deleted: false })
      expect(extraction).not.toHaveBeenCalled()
      expect(unbind).not.toHaveBeenCalled()
      expect(storage.delete).not.toHaveBeenCalled()
    })
  })

  describe("E2E uploads", () => {
    function spyInsertEcho() {
      return spyOn(AttachmentRepository, "insert").mockImplementation(async (_client, params) => ({
        id: params.id,
        workspaceId: params.workspaceId,
        streamId: null,
        messageId: null,
        uploadedBy: params.uploadedBy,
        filename: params.filename,
        mimeType: params.mimeType,
        sizeBytes: params.sizeBytes,
        storageProvider: "s3",
        storagePath: params.storagePath,
        processingStatus: params.processingStatus ?? "pending",
        safetyStatus: params.safetyStatus ?? AttachmentSafetyStatuses.PENDING_SCAN,
        e2eOnly: params.e2eOnly ?? false,
        thumbnailStoragePath: null,
        width: null,
        height: null,
        normalizedAudioStoragePath: null,
        durationMs: null,
        waveform: null,
        createdAt: new Date(),
      }))
    }

    it("skips the malware scan, emits no processor event, and persists e2e_unscanned + skipped", async () => {
      spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, callback: (client: any) => Promise<any>) =>
        callback({})) as any)
      const insertSpy = spyInsertEcho()
      const outboxSpy = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as never)

      const { service, malwareScanner } = createService()

      const attachment = await service.create({
        id: "attach_e2e",
        workspaceId: "ws_1",
        uploadedBy: "usr_1",
        filename: "encrypted",
        mimeType: "application/octet-stream",
        sizeBytes: 2048,
        storagePath: "ws_1/attach_e2e/encrypted",
        e2e: true,
      })

      // The scanner never runs on ciphertext, and no processor work is dispatched.
      expect(malwareScanner.scan).not.toHaveBeenCalled()
      expect(outboxSpy).not.toHaveBeenCalled()

      expect(insertSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          e2eOnly: true,
          safetyStatus: AttachmentSafetyStatuses.E2E_UNSCANNED,
          processingStatus: "skipped",
        })
      )
      expect(attachment).toMatchObject({
        e2eOnly: true,
        safetyStatus: AttachmentSafetyStatuses.E2E_UNSCANNED,
        processingStatus: "skipped",
      })
    })
  })

  it("quarantines stale pending scans and returns recovered count", async () => {
    spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, callback: (client: any) => Promise<any>) =>
      callback({})) as any)
    const quarantineSpy = spyOn(AttachmentRepository, "quarantineStalePendingScans").mockResolvedValue([
      "attach_1",
      "attach_2",
    ])

    const { service } = createService()
    const recovered = await service.recoverStalePendingScans({ staleThresholdMs: 60_000, batchSize: 25 })

    expect(recovered).toBe(2)
    expect(quarantineSpy).toHaveBeenCalledTimes(1)
    expect(quarantineSpy.mock.calls[0]?.[1]?.limit).toBe(25)
    expect(quarantineSpy.mock.calls[0]?.[1]?.olderThan).toBeInstanceOf(Date)
  })

  describe("getAccessible", () => {
    beforeEach(() => {
      spyOn(AttachmentRepository, "listFromEndedShare").mockResolvedValue(new Set())
    })

    it("should return null when the file came from a share that has ended", async () => {
      spyOn(AttachmentRepository, "findById").mockResolvedValue(makeAttachment({ streamId: "stream_a" }))
      spyOn(AttachmentRepository, "listFromEndedShare").mockResolvedValue(new Set(["attach_1"]))

      const { service } = createService()
      const result = await service.getAccessible("attach_1", { workspaceId: "ws_1", accessibleStreamIds: ["stream_a"] })

      expect(result).toBeNull()
    })

    it("returns the attachment when its owning stream is in the accessible set", async () => {
      spyOn(AttachmentRepository, "findById").mockResolvedValue(makeAttachment({ streamId: "stream_a" }))
      const refSpy = spyOn(AttachmentReferenceRepository, "findReferencingStreamIds").mockResolvedValue([])

      const { service } = createService()
      const result = await service.getAccessible("attach_1", { workspaceId: "ws_1", accessibleStreamIds: ["stream_a"] })

      expect(result?.id).toBe("attach_1")
      expect(refSpy).not.toHaveBeenCalled()
    })

    it("returns the attachment when a reference points to an accessible stream", async () => {
      spyOn(AttachmentRepository, "findById").mockResolvedValue(makeAttachment({ streamId: "stream_origin" }))
      const refSpy = spyOn(AttachmentReferenceRepository, "findReferencingStreamIds").mockResolvedValue([
        "stream_b",
        "stream_other",
      ])

      const { service } = createService()
      const result = await service.getAccessible("attach_1", { workspaceId: "ws_1", accessibleStreamIds: ["stream_b"] })

      expect(result?.id).toBe("attach_1")
      expect(refSpy).toHaveBeenCalledTimes(1)
    })

    it("returns null when neither the owning stream nor any reference is accessible", async () => {
      spyOn(AttachmentRepository, "findById").mockResolvedValue(makeAttachment({ streamId: "stream_origin" }))
      spyOn(AttachmentReferenceRepository, "findReferencingStreamIds").mockResolvedValue(["stream_other"])

      const { service } = createService()
      const result = await service.getAccessible("attach_1", { workspaceId: "ws_1", accessibleStreamIds: ["stream_a"] })

      expect(result).toBeNull()
    })

    it("returns null when the attachment is sharing-blocked even if the stream is accessible", async () => {
      spyOn(AttachmentRepository, "findById").mockResolvedValue(
        makeAttachment({ streamId: "stream_a", safetyStatus: AttachmentSafetyStatuses.QUARANTINED })
      )

      const { service } = createService()
      const result = await service.getAccessible("attach_1", { workspaceId: "ws_1", accessibleStreamIds: ["stream_a"] })

      expect(result).toBeNull()
    })
  })
})

describe("completeReservedUpload concurrent-overwrite recovery", () => {
  afterEach(() => {
    mock.restore()
  })

  it("marks the scan-window row failed (retryable) when the stored bytes changed during the scan", async () => {
    spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, callback: (client: any) => Promise<any>) =>
      callback({})) as any)
    const attachment = makeAttachment({
      id: "attach_swap",
      messageId: "msg_1",
      streamId: "stream_1",
      safetyStatus: AttachmentSafetyStatuses.PENDING_UPLOAD,
    })
    spyOn(AttachmentUploadRepository, "findByAttachmentId").mockResolvedValue({
      attachmentId: "attach_swap",
      workspaceId: attachment.workspaceId,
      uploadedBy: "usr_1",
      status: "uploading",
      expectedSizeBytes: 10,
    } as any)
    spyOn(AttachmentRepository, "findByIdForUpdate").mockResolvedValue(attachment)
    spyOn(AttachmentRepository, "findById").mockResolvedValue(attachment)
    spyOn(AttachmentRepository, "updateSafetyStatus").mockResolvedValue(true)
    spyOn(AttachmentUploadRepository, "markUploaded").mockResolvedValue({ status: "uploaded" } as any)
    // The row is at `uploaded` (scan window) by the time the mismatch is
    // detected — markFailed MUST still win, or the row wedges until the
    // sweep falsely quarantines a legitimate file.
    const markFailed = spyOn(AttachmentUploadRepository, "markFailed").mockResolvedValue({ status: "failed" } as any)
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue(undefined as any)

    const { service, storage } = createService()
    storage.getObjectStat = mock(async () => ({ sizeBytes: 10, etag: "etag-entry" }))
    // Entry stat and settle stat disagree → concurrent overwrite detected.
    storage.getObjectStat.mockResolvedValueOnce({ sizeBytes: 10, etag: "etag-entry" })
    storage.getObjectStat.mockResolvedValueOnce({ sizeBytes: 10, etag: "etag-swapped" })

    const result = await service.completeReservedUpload({ attachment })

    expect(result).toEqual({ status: "conflict", reason: expect.stringContaining("retry") })
    expect(markFailed).toHaveBeenCalledWith(expect.anything(), attachment.workspaceId, "attach_swap", {
      code: "concurrent_overwrite",
      message: expect.any(String),
    })
    // Bound attachment → viewers are told the upload failed.
    expect(outbox).toHaveBeenCalledWith(
      expect.anything(),
      "attachment:upload_status_changed",
      expect.objectContaining({ attachmentId: "attach_swap", uploadStatus: "failed" })
    )
  })
})

// The single chokepoint both upload entry points (first-party + public API)
// delegate to, so the "E2E ⇒ no real metadata on the server" rule is proven
// once for both paths.
describe("buildUploadParams", () => {
  const file: UploadedFileFacts = {
    id: "attach_1",
    workspaceId: "ws_1",
    uploadedBy: "usr_1",
    filename: "Q3-layoffs.xlsx",
    mimeType: "application/vnd.ms-excel",
    sizeBytes: 2048,
    storagePath: "ws_1/attach_1/Q3-layoffs.xlsx",
  }

  it("replaces the real filename/mime with placeholders for an E2E upload", () => {
    const params = buildUploadParams(file, true)
    expect(params).toEqual({
      ...file,
      filename: E2E_PLACEHOLDER_FILENAME,
      mimeType: E2E_PLACEHOLDER_MIME_TYPE,
      e2e: true,
    })
    // The real name must never survive onto the params the server persists.
    expect(params.filename).not.toBe(file.filename)
    expect(params.mimeType).not.toBe(file.mimeType)
    // Ciphertext size is the one fact that can't be hidden — it's the S3 object.
    expect(params.sizeBytes).toBe(2048)
  })
})

describe("e2eUploadFlagSchema", () => {
  it("reads only the form string 'true' or a JSON true as an E2E upload, and never rejects the body", () => {
    const flag = (body: unknown) => e2eUploadFlagSchema.parse(body)

    expect({
      absentBody: flag(undefined),
      nullBody: flag(null),
      arrayBody: flag(["true"]),
      noField: flag({}),
      formTrue: flag({ e2e: "true" }),
      jsonTrue: flag({ e2e: true }),
      formFalse: flag({ e2e: "false" }),
      jsonFalse: flag({ e2e: false }),
      upperCase: flag({ e2e: "TRUE" }),
      repeated: flag({ e2e: ["true", "true"] }),
    }).toEqual({
      absentBody: false,
      nullBody: false,
      arrayBody: false,
      noField: false,
      formTrue: true,
      jsonTrue: true,
      formFalse: false,
      jsonFalse: false,
      upperCase: false,
      repeated: false,
    })
  })
})

describe("AttachmentService.copyForPersona", () => {
  afterEach(() => mock.restore())

  function setupCopyTransaction() {
    spyOn(db, "withTransaction").mockImplementation((async (_db: unknown, fn: (client: any) => Promise<any>) =>
      fn({})) as any)
  }

  const SOURCE = makeAttachment({
    id: "attach_src",
    workspaceId: "ws_1",
    streamId: "stream_origin",
    messageId: "msg_origin",
    filename: "runbook.md",
    mimeType: "text/markdown",
    sizeBytes: 512,
    storagePath: "ws_1/attach_src/runbook.md",
    processingStatus: "completed",
    thumbnailStoragePath: null,
    width: null,
    height: null,
    normalizedAudioStoragePath: null,
    durationMs: null,
    waveform: null,
  })

  it("server-side copies the object to the new key and inserts an unbound CLEAN row with copied processing status", async () => {
    setupCopyTransaction()
    const { service, storage } = createService()
    const insert = spyOn(AttachmentRepository, "insert").mockResolvedValue(
      makeAttachment({ id: "attach_copy", storagePath: "ws_1/attach_copy/runbook.md" })
    )
    spyOn(AttachmentExtractionRepository, "copyForAttachment").mockResolvedValue(true)
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await service.copyForPersona({ source: SOURCE, newId: "attach_copy", uploadedBy: "usr_caller" })

    expect(storage.copyObject).toHaveBeenCalledWith("ws_1/attach_src/runbook.md", "ws_1/attach_copy/runbook.md")
    expect(insert.mock.calls[0]![1]).toMatchObject({
      id: "attach_copy",
      workspaceId: "ws_1",
      uploadedBy: "usr_caller",
      filename: "runbook.md",
      mimeType: "text/markdown",
      sizeBytes: 512,
      storagePath: "ws_1/attach_copy/runbook.md",
      safetyStatus: AttachmentSafetyStatuses.CLEAN,
      processingStatus: "completed",
    })
    // stream/message are never set on a persona copy (owned outright).
    expect(insert.mock.calls[0]![1].streamId).toBeUndefined()
    // Extraction was copied → the normal pipeline is NOT kicked (no re-embed).
    expect(outbox).not.toHaveBeenCalled()
  })

  it("best-effort deletes the copied object when the insert transaction throws (never orphan the bytes)", async () => {
    setupCopyTransaction()
    const { service, storage } = createService()
    spyOn(AttachmentRepository, "insert").mockRejectedValue(new Error("insert boom"))

    await expect(
      service.copyForPersona({ source: SOURCE, newId: "attach_copy", uploadedBy: "usr_caller" })
    ).rejects.toThrow("insert boom")

    // The S3 copy already ran, so the object must be cleaned up.
    expect(storage.copyObject).toHaveBeenCalledWith("ws_1/attach_src/runbook.md", "ws_1/attach_copy/runbook.md")
    expect(storage.delete).toHaveBeenCalledWith("ws_1/attach_copy/runbook.md")
  })
})
