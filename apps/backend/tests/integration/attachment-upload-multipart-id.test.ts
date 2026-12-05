import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase } from "./setup"
import { AttachmentUploadRepository } from "../../src/features/attachments"
import { attachmentId, attachmentUploadId, userId, workspaceId } from "../../src/lib/id"

describe("AttachmentUploadRepository multipart upload id", () => {
  let pool: Pool
  const ws = workspaceId()

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function insertUpload() {
    return AttachmentUploadRepository.insert(pool, {
      id: attachmentUploadId(),
      workspaceId: ws,
      attachmentId: attachmentId(),
      uploadedBy: userId(),
      expectedSizeBytes: 33 * 1024 * 1024,
      multipartPartSizeBytes: 16 * 1024 * 1024,
    })
  }

  test("should keep the first stored id when a second caller sets one", async () => {
    const upload = await insertUpload()
    const first = await AttachmentUploadRepository.setMultipartUploadId(pool, ws, upload.attachmentId, "upload-a")
    const second = await AttachmentUploadRepository.setMultipartUploadId(pool, ws, upload.attachmentId, "upload-b")
    const row = await AttachmentUploadRepository.findByAttachmentId(pool, ws, upload.attachmentId)
    expect({ first, second, stored: row?.multipartUploadId, partSize: row?.multipartPartSizeBytes }).toEqual({
      first: "upload-a",
      second: "upload-a",
      stored: "upload-a",
      partSize: 16 * 1024 * 1024,
    })
  })

  test("should return the winner's id to a caller blocked behind a concurrent set", async () => {
    const upload = await insertUpload()
    const winner = await pool.connect()
    try {
      await winner.query("BEGIN")
      await AttachmentUploadRepository.setMultipartUploadId(winner, ws, upload.attachmentId, "upload-a")
      const loser = AttachmentUploadRepository.setMultipartUploadId(pool, ws, upload.attachmentId, "upload-b")
      await new Promise((resolve) => setTimeout(resolve, 100))
      await winner.query("COMMIT")
      expect(await loser).toBe("upload-a")
    } finally {
      winner.release()
    }
  })

  test("should return null when the row does not exist in the workspace", async () => {
    const upload = await insertUpload()
    expect({
      missing: await AttachmentUploadRepository.setMultipartUploadId(pool, ws, attachmentId(), "upload-a"),
      otherWorkspace: await AttachmentUploadRepository.setMultipartUploadId(
        pool,
        workspaceId(),
        upload.attachmentId,
        "upload-a"
      ),
    }).toEqual({ missing: null, otherWorkspace: null })
  })

  test("should clear only the id the caller saw so a fresh one can be set", async () => {
    const upload = await insertUpload()
    await AttachmentUploadRepository.setMultipartUploadId(pool, ws, upload.attachmentId, "upload-a")
    await AttachmentUploadRepository.clearMultipartUploadId(pool, ws, upload.attachmentId, "upload-stale")
    const afterStaleClear = (await AttachmentUploadRepository.findByAttachmentId(pool, ws, upload.attachmentId))
      ?.multipartUploadId
    await AttachmentUploadRepository.clearMultipartUploadId(pool, ws, upload.attachmentId, "upload-a")
    const reset = await AttachmentUploadRepository.setMultipartUploadId(pool, ws, upload.attachmentId, "upload-c")
    expect({ afterStaleClear, reset }).toEqual({ afterStaleClear: "upload-a", reset: "upload-c" })
  })
})
