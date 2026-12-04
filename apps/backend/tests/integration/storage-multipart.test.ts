import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { createTestStorage } from "./setup"
import type { StorageProvider } from "../../src/lib/storage/s3-client"

const MIN_PART_BYTES = 5 * 1024 * 1024

describe("S3 multipart storage", () => {
  let storage: StorageProvider
  const cleanups: Array<() => Promise<void>> = []

  beforeAll(() => {
    storage = createTestStorage()
  })

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
  })

  async function startUpload(contentType: string) {
    const key = `test/multipart/${crypto.randomUUID()}`
    const uploadId = await storage.createMultipartUpload(key, contentType)
    cleanups.push(async () => {
      await storage.abortMultipartUpload(key, uploadId)
      await storage.delete(key)
    })
    return { key, uploadId }
  }

  async function putPart(key: string, uploadId: string, partNumber: number, body: Buffer, signedLength = body.length) {
    const url = await storage.getSignedUploadPartUrl(key, uploadId, partNumber, signedLength, 600)
    const response = await fetch(url, { method: "PUT", body })
    await response.arrayBuffer()
    return response.status
  }

  test("should assemble the object from signed part uploads when parts are re-uploaded", async () => {
    const { key, uploadId } = await startUpload("video/mp4")
    const part1 = randomBytes(MIN_PART_BYTES)
    const part1Retry = randomBytes(MIN_PART_BYTES)
    const part2 = randomBytes(1234)

    const statuses = {
      part1: await putPart(key, uploadId, 1, part1),
      part2: await putPart(key, uploadId, 2, part2),
      part1Retry: await putPart(key, uploadId, 1, part1Retry),
      wrongLength: await putPart(key, uploadId, 2, part2.subarray(0, 1000), part2.length),
    }

    const parts = await storage.listUploadedParts(key, uploadId)
    expect({
      statuses,
      parts: parts?.map(({ partNumber, sizeBytes }) => ({ partNumber, sizeBytes })),
    }).toEqual({
      statuses: { part1: 200, part2: 200, part1Retry: 200, wrongLength: 403 },
      parts: [
        { partNumber: 1, sizeBytes: MIN_PART_BYTES },
        { partNumber: 2, sizeBytes: part2.length },
      ],
    })

    await storage.completeMultipartUpload(key, uploadId, parts!)

    const download = await fetch(await storage.getSignedDownloadUrl(key))
    const bytes = Buffer.from(await download.arrayBuffer())
    expect({
      sizeBytes: await storage.getObjectSize(key),
      contentType: download.headers.get("content-type"),
      matches: bytes.equals(Buffer.concat([part1Retry, part2])),
      listedAfterComplete: await storage.listUploadedParts(key, uploadId),
    }).toEqual({
      sizeBytes: MIN_PART_BYTES + part2.length,
      contentType: "video/mp4",
      matches: true,
      listedAfterComplete: null,
    })
  })

  test("should report the upload gone and accept a repeat abort when the upload is aborted", async () => {
    const { key, uploadId } = await startUpload("application/octet-stream")
    await putPart(key, uploadId, 1, randomBytes(100))

    await storage.abortMultipartUpload(key, uploadId)

    expect(await storage.listUploadedParts(key, uploadId)).toBeNull()
    await storage.abortMultipartUpload(key, uploadId)
  })
})
