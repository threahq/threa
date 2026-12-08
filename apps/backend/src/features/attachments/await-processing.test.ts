import { afterAll, describe, it, expect, mock, beforeEach } from "bun:test"
import { awaitAttachmentProcessing, hasPendingAttachmentProcessing } from "./await-processing"
import { AttachmentRepository } from "./repository"
import type { Attachment } from "./repository"

const originalFindByIds = AttachmentRepository.findByIds

afterAll(() => {
  AttachmentRepository.findByIds = originalFindByIds
})

describe("awaitAttachmentProcessing", () => {
  beforeEach(() => {
    AttachmentRepository.findByIds = originalFindByIds
  })

  it("returns completed for already-completed attachments", async () => {
    const mockPool = {} as any
    const mockAttachment: Attachment = {
      id: "attach_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      messageId: "msg_1",
      uploadedBy: "user_1",
      filename: "test.png",
      mimeType: "image/png",
      sizeBytes: 1024,
      storageProvider: "s3",
      storagePath: "/test/path",
      processingStatus: "completed",
      safetyStatus: "clean",
      e2eOnly: false,
      thumbnailStoragePath: null,
      width: null,
      height: null,
      normalizedAudioStoragePath: null,
      durationMs: null,
      waveform: null,
      createdAt: new Date(),
    }

    const findByIds = mock(() => Promise.resolve([mockAttachment]))
    AttachmentRepository.findByIds = findByIds

    const result = await awaitAttachmentProcessing(mockPool, "ws_1", ["attach_1"], 1000)

    expect(findByIds).toHaveBeenCalledWith(mockPool, "ws_1", ["attach_1"])
    expect(result).toEqual({
      allCompleted: true,
      completedIds: ["attach_1"],
      failedOrTimedOutIds: [],
    })
  })

  it("returns failed status for failed attachments", async () => {
    const mockPool = {} as any
    const mockAttachment: Attachment = {
      id: "attach_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      messageId: "msg_1",
      uploadedBy: "user_1",
      filename: "test.png",
      mimeType: "image/png",
      sizeBytes: 1024,
      storageProvider: "s3",
      storagePath: "/test/path",
      processingStatus: "failed",
      safetyStatus: "clean",
      e2eOnly: false,
      thumbnailStoragePath: null,
      width: null,
      height: null,
      normalizedAudioStoragePath: null,
      durationMs: null,
      waveform: null,
      createdAt: new Date(),
    }

    AttachmentRepository.findByIds = mock(() => Promise.resolve([mockAttachment]))

    const result = await awaitAttachmentProcessing(mockPool, "ws_1", ["attach_1"], 1000)

    expect(result).toEqual({
      allCompleted: false,
      completedIds: [],
      failedOrTimedOutIds: ["attach_1"],
    })
  })

  it("times out for pending attachments", async () => {
    const mockPool = {} as any
    const mockAttachment: Attachment = {
      id: "attach_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      messageId: "msg_1",
      uploadedBy: "user_1",
      filename: "pending.png",
      mimeType: "image/png",
      sizeBytes: 1024,
      storageProvider: "s3",
      storagePath: "/test/path",
      processingStatus: "pending",
      safetyStatus: "clean",
      e2eOnly: false,
      thumbnailStoragePath: null,
      width: null,
      height: null,
      normalizedAudioStoragePath: null,
      durationMs: null,
      waveform: null,
      createdAt: new Date(),
    }

    AttachmentRepository.findByIds = mock(() => Promise.resolve([mockAttachment]))

    // Use very short timeout to speed up test
    const result = await awaitAttachmentProcessing(mockPool, "ws_1", ["attach_1"], 100)

    expect(result.allCompleted).toBe(false)
    expect(result.completedIds).toHaveLength(0)
    expect(result.failedOrTimedOutIds).toContain("attach_1")
  })
})

describe("hasPendingAttachmentProcessing", () => {
  beforeEach(() => {
    AttachmentRepository.findByIds = originalFindByIds
  })

  it("returns true when any attachment is pending", async () => {
    const mockPool = {} as any
    const mockAttachment: Attachment = {
      id: "attach_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      messageId: "msg_1",
      uploadedBy: "user_1",
      filename: "test.png",
      mimeType: "image/png",
      sizeBytes: 1024,
      storageProvider: "s3",
      storagePath: "/test/path",
      processingStatus: "pending",
      safetyStatus: "clean",
      e2eOnly: false,
      thumbnailStoragePath: null,
      width: null,
      height: null,
      normalizedAudioStoragePath: null,
      durationMs: null,
      waveform: null,
      createdAt: new Date(),
    }

    const findByIds = mock(() => Promise.resolve([mockAttachment]))
    AttachmentRepository.findByIds = findByIds

    const result = await hasPendingAttachmentProcessing(mockPool, "ws_1", ["attach_1"])

    expect(findByIds).toHaveBeenCalledWith(mockPool, "ws_1", ["attach_1"])
    expect(result).toBe(true)
  })
})
