import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { ListMultipartUploadsCommand, S3Client } from "@aws-sdk/client-s3"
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

  test("should assemble the object from signed part uploads when a part is re-sent", async () => {
    const { key, uploadId } = await startUpload("video/mp4")
    const part1 = randomBytes(MIN_PART_BYTES)
    const part1Retry = Buffer.from(part1)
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

  function streamKey() {
    const key = `test/multipart-stream/${crypto.randomUUID()}`
    cleanups.push(() => storage.delete(key))
    return key
  }

  async function* unevenChunks(bytes: Buffer, failAfterBytes?: number) {
    const sizes = [1, 7 * 1024 * 1024, 3, 11 * 1024 * 1024 + 5, 64 * 1024]
    let offset = 0
    for (let i = 0; offset < bytes.length; i++) {
      if (failAfterBytes !== undefined && offset >= failAfterBytes) throw new Error("source broke")
      const end = Math.min(bytes.length, offset + sizes[i % sizes.length])
      yield new Uint8Array(bytes.buffer, bytes.byteOffset + offset, end - offset)
      offset = end
    }
  }

  async function pendingUploads(key: string) {
    const client = new S3Client({
      region: process.env.S3_REGION,
      endpoint: process.env.S3_ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
    })
    const response = await client.send(new ListMultipartUploadsCommand({ Bucket: process.env.S3_BUCKET, Prefix: key }))
    return (response.Uploads ?? []).map((upload) => upload.UploadId)
  }

  test("should store a stream of uneven chunks larger than one part byte for byte", async () => {
    const key = streamKey()
    const bytes = randomBytes(40 * 1024 * 1024 + 17)

    await storage.putObjectStream(key, unevenChunks(bytes), "video/mp4")

    expect({ matches: (await storage.getObject(key)).equals(bytes), pending: await pendingUploads(key) }).toEqual({
      matches: true,
      pending: [],
    })
  })

  test("should leave no object and no pending upload when the stream throws after a part was sent", async () => {
    const key = streamKey()

    await expect(
      storage.putObjectStream(key, unevenChunks(randomBytes(40 * 1024 * 1024), 20 * 1024 * 1024), "video/mp4")
    ).rejects.toThrow("source broke")

    expect({ stored: await storage.objectExists(key), pending: await pendingUploads(key) }).toEqual({
      stored: false,
      pending: [],
    })
  })

  test("should refuse an empty stream and leave no pending upload", async () => {
    const key = streamKey()

    await expect(storage.putObjectStream(key, unevenChunks(Buffer.alloc(0)), "video/mp4")).rejects.toThrow(
      "Refused to store an empty stream"
    )

    expect({ stored: await storage.objectExists(key), pending: await pendingUploads(key) }).toEqual({
      stored: false,
      pending: [],
    })
  })
})
