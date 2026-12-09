import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { crc32 } from "node:zlib"
import { Readable } from "node:stream"
import {
  S3Client,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  ListPartsCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  NoSuchKey,
  NoSuchUpload,
  NotFound,
  type S3ClientConfig,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import type { S3Config } from "../env"
import { logger } from "../logger"
import { readInWindows, resolveByteRange } from "./windowed-read"

export interface SignedDownloadUrlOptions {
  expiresIn?: number
  responseContentDisposition?: string
}

export interface ObjectContent {
  stream: Readable
  contentLength?: number
  /** Set when the request's Range header selected a slice of the object. */
  contentRange?: string
}

export interface StorageProvider {
  getObjectSize(key: string): Promise<number>
  objectExists(key: string): Promise<boolean>
  /**
   * Size + ETag of the stored object in one HeadObject (quotes stripped from
   * the ETag). The authoritative source for "what actually landed" — multer's
   * reported size is 0 for large bodies (lib-storage multipart never emits
   * `total` for streams) and its ETag shape varies by upload mode.
   */
  getObjectStat(key: string): Promise<{ sizeBytes: number; etag: string }>
  getSignedDownloadUrl(key: string, options?: SignedDownloadUrlOptions): Promise<string>
  getObject(key: string): Promise<Buffer>
  /** Fetch first N bytes of an object using HTTP Range header */
  getObjectRange(key: string, start: number, end: number): Promise<Buffer>
  getObjectStream(key: string): Promise<Readable>
  /** Stream an object with the metadata needed to proxy it over HTTP (optionally a Range slice). */
  getObjectContent(key: string, options?: { range?: string }): Promise<ObjectContent>
  putObject(key: string, body: Buffer, contentType: string): Promise<void>
  /** Streams a local file into `key` without buffering it in memory. */
  putObjectFile(key: string, filePath: string, contentType: string): Promise<void>
  /**
   * Server-side copy of an existing object to a new key (no bytes transit the
   * app). Used by persona knowledge-by-reference: attaching an existing file to
   * a persona copies its bytes to a fresh key so the persona owns an independent
   * copy (copy-on-attach). `srcKey` is URL-encoded into `CopySource` so keys with
   * spaces/unicode filenames round-trip.
   */
  copyObject(srcKey: string, destKey: string): Promise<void>
  delete(key: string): Promise<void>
  createMultipartUpload(key: string, contentType: string): Promise<string>
  /** The URL signs `content-length`, so S3 refuses a part of any other size. */
  getSignedUploadPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    contentLength: number,
    expiresIn: number
  ): Promise<string>
  /** Deduped by part number (last wins), ascending; `null` once the upload no longer exists. */
  listUploadedParts(key: string, uploadId: string): Promise<UploadedPart[] | null>
  /** `false` once the upload no longer exists (already completed or aborted). */
  completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<boolean>
  /** A missing upload counts as aborted. */
  abortMultipartUpload(key: string, uploadId: string): Promise<void>
  /** Multipart upload of a stream of unknown length; any error, including one from `body`, aborts it. */
  putObjectStream(key: string, body: AsyncIterable<Uint8Array>, contentType: string): Promise<void>
}

/** Buffer bodies keep the checksum a plain header (no aws-chunked); S3 needs every part but the last ≥ 5 MiB. */
const STREAM_PART_SIZE_BYTES = 16 * 1024 * 1024

export interface UploadedPart {
  partNumber: number
  sizeBytes: number
  etag: string
}

function s3ClientConfig(config: S3Config): S3ClientConfig {
  return {
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    ...(config.endpoint && {
      endpoint: config.endpoint,
      forcePathStyle: true,
    }),
  }
}

export function isMissingObjectError(error: unknown): boolean {
  return error instanceof NoSuchKey
}

export function createS3Client(config: S3Config): S3Client {
  return new S3Client(s3ClientConfig(config))
}

/**
 * Creates an S3 storage provider for download URLs and deletions.
 * Uploads are handled by multer-s3 middleware (streaming, no temp files).
 */
export function createS3Storage(config: S3Config, client: S3Client): StorageProvider {
  // The default checksum mode bakes an empty-body CRC32 into presigned upload URLs, so every PUT fails BadDigest.
  const uploadPresignClient = new S3Client({ ...s3ClientConfig(config), requestChecksumCalculation: "WHEN_REQUIRED" })

  const storage: StorageProvider = {
    async getObjectSize(key: string): Promise<number> {
      const response = await client.send(
        new HeadObjectCommand({
          Bucket: config.bucket,
          Key: key,
        })
      )

      const contentLength = response.ContentLength

      if (typeof contentLength !== "number" || !Number.isSafeInteger(contentLength) || contentLength < 0) {
        throw new Error(`S3 HeadObject missing valid ContentLength for key: ${key}`)
      }

      return contentLength
    },

    async objectExists(key: string): Promise<boolean> {
      try {
        await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }))
        return true
      } catch (error) {
        if (error instanceof NotFound) return false
        throw error
      }
    },

    async getObjectStat(key: string): Promise<{ sizeBytes: number; etag: string }> {
      const response = await client.send(
        new HeadObjectCommand({
          Bucket: config.bucket,
          Key: key,
        })
      )
      const contentLength = response.ContentLength
      if (typeof contentLength !== "number" || !Number.isSafeInteger(contentLength) || contentLength < 0) {
        throw new Error(`S3 HeadObject missing valid ContentLength for key: ${key}`)
      }
      const etag = response.ETag
      if (!etag) {
        throw new Error(`S3 HeadObject missing ETag for key: ${key}`)
      }
      return { sizeBytes: contentLength, etag: etag.replaceAll('"', "") }
    },

    async getSignedDownloadUrl(key: string, options?: SignedDownloadUrlOptions): Promise<string> {
      const { expiresIn = 900, responseContentDisposition } = options ?? {}
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(responseContentDisposition && { ResponseContentDisposition: responseContentDisposition }),
      })
      return getSignedUrl(client, command, { expiresIn })
    },

    async getObject(key: string): Promise<Buffer> {
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
      })
      const response = await client.send(command)

      if (!response.Body) {
        throw new Error(`No body in S3 response for key: ${key}`)
      }

      const chunks: Uint8Array[] = []
      for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
        chunks.push(chunk)
      }
      return Buffer.concat(chunks)
    },

    async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        Range: `bytes=${start}-${end}`,
      })
      const response = await client.send(command)

      if (!response.Body) {
        throw new Error(`No body in S3 response for key: ${key}`)
      }

      const chunks: Uint8Array[] = []
      for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
        chunks.push(chunk)
      }
      return Buffer.concat(chunks)
    },

    async getObjectStream(key: string): Promise<Readable> {
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
      })
      const response = await client.send(command)

      if (!response.Body) {
        throw new Error(`No body in S3 response for key: ${key}`)
      }

      return response.Body as Readable
    },

    async getObjectContent(key: string, options?: { range?: string }): Promise<ObjectContent> {
      const { sizeBytes, etag } = await storage.getObjectStat(key)
      const range = options?.range ? resolveByteRange(options.range, sizeBytes) : undefined
      const { start, end } = range ?? { start: 0, end: sizeBytes - 1 }
      const windows = readInWindows(start, end, async (from, to) => {
        // Pinned to one version: an object replaced between windows fails the read instead of mixing bytes.
        const response = await client.send(
          new GetObjectCommand({ Bucket: config.bucket, Key: key, Range: `bytes=${from}-${to}`, IfMatch: `"${etag}"` })
        )
        if (!response.Body) throw new Error(`No body in S3 response for key: ${key}`)
        return response.Body as Readable
      })
      return {
        stream: Readable.from(windows, { objectMode: false }),
        contentLength: end - start + 1,
        contentRange: range && `bytes ${start}-${end}/${sizeBytes}`,
      }
    },

    async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        })
      )
    },

    async putObjectFile(key: string, filePath: string, contentType: string): Promise<void> {
      const { size } = await stat(filePath)
      // A precomputed checksum keeps the SDK from wrapping the stream in aws-chunked
      // trailer encoding, which S3-compatible stores intermittently reject with a 500.
      let checksum = 0
      for await (const chunk of createReadStream(filePath)) checksum = crc32(chunk as Buffer, checksum)
      const checksumBytes = Buffer.alloc(4)
      checksumBytes.writeUInt32BE(checksum >>> 0)
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: createReadStream(filePath),
          ContentLength: size,
          ContentType: contentType,
          ChecksumCRC32: checksumBytes.toString("base64"),
        })
      )
    },

    async copyObject(srcKey: string, destKey: string): Promise<void> {
      await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          Key: destKey,
          CopySource: `${config.bucket}/${encodeURIComponent(srcKey)}`,
        })
      )
    },

    async delete(key: string): Promise<void> {
      await client.send(
        new DeleteObjectCommand({
          Bucket: config.bucket,
          Key: key,
        })
      )
    },

    async createMultipartUpload(key: string, contentType: string): Promise<string> {
      const response = await client.send(
        new CreateMultipartUploadCommand({ Bucket: config.bucket, Key: key, ContentType: contentType })
      )
      if (!response.UploadId) {
        throw new Error(`S3 CreateMultipartUpload returned no UploadId for key: ${key}`)
      }
      return response.UploadId
    },

    async getSignedUploadPartUrl(
      key: string,
      uploadId: string,
      partNumber: number,
      contentLength: number,
      expiresIn: number
    ): Promise<string> {
      const command = new UploadPartCommand({
        Bucket: config.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: contentLength,
      })
      return getSignedUrl(uploadPresignClient, command, { expiresIn, signableHeaders: new Set(["content-length"]) })
    },

    async listUploadedParts(key: string, uploadId: string): Promise<UploadedPart[] | null> {
      let response
      try {
        response = await client.send(new ListPartsCommand({ Bucket: config.bucket, Key: key, UploadId: uploadId }))
      } catch (error) {
        if (error instanceof NoSuchUpload) return null
        throw error
      }
      if (response.IsTruncated) {
        throw new Error(`S3 ListParts truncated for key: ${key}`)
      }
      // SeaweedFS lists a re-uploaded part number once per upload, in no fixed order; clients only re-send identical bytes.
      const byNumber = new Map<number, UploadedPart>()
      for (const part of response.Parts ?? []) {
        if (part.PartNumber === undefined || part.Size === undefined || !part.ETag) {
          throw new Error(`S3 ListParts returned an incomplete part for key: ${key}`)
        }
        byNumber.set(part.PartNumber, { partNumber: part.PartNumber, sizeBytes: part.Size, etag: part.ETag })
      }
      return [...byNumber.values()].sort((a, b) => a.partNumber - b.partNumber)
    },

    async completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<boolean> {
      try {
        await client.send(
          new CompleteMultipartUploadCommand({
            Bucket: config.bucket,
            Key: key,
            UploadId: uploadId,
            MultipartUpload: { Parts: parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })) },
          })
        )
        return true
      } catch (error) {
        if (error instanceof NoSuchUpload) return false
        throw error
      }
    },

    async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
      try {
        await client.send(new AbortMultipartUploadCommand({ Bucket: config.bucket, Key: key, UploadId: uploadId }))
      } catch (error) {
        if (error instanceof NoSuchUpload) return
        throw error
      }
    },

    async putObjectStream(key: string, body: AsyncIterable<Uint8Array>, contentType: string): Promise<void> {
      const uploadId = await storage.createMultipartUpload(key, contentType)
      const parts: UploadedPart[] = []
      const sendPart = async (part: Buffer) => {
        const partNumber = parts.length + 1
        const response = await client.send(
          new UploadPartCommand({
            Bucket: config.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumber: partNumber,
            Body: part,
          })
        )
        if (!response.ETag) throw new Error(`S3 UploadPart returned no ETag for key: ${key}`)
        parts.push({ partNumber, sizeBytes: part.byteLength, etag: response.ETag })
      }
      try {
        let pending: Buffer[] = []
        let pendingBytes = 0
        for await (const chunk of body) {
          let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
          while (pendingBytes + rest.byteLength >= STREAM_PART_SIZE_BYTES) {
            const take = STREAM_PART_SIZE_BYTES - pendingBytes
            await sendPart(Buffer.concat([...pending, rest.subarray(0, take)]))
            rest = rest.subarray(take)
            pending = []
            pendingBytes = 0
          }
          if (rest.byteLength > 0) {
            pending.push(rest)
            pendingBytes += rest.byteLength
          }
        }
        if (pendingBytes > 0) await sendPart(Buffer.concat(pending))
        if (parts.length === 0) throw new Error(`Refused to store an empty stream for key: ${key}`)
        if (!(await storage.completeMultipartUpload(key, uploadId, parts))) {
          throw new Error(`S3 multipart upload vanished before completion for key: ${key}`)
        }
      } catch (error) {
        await storage.abortMultipartUpload(key, uploadId).catch((abortError) => {
          logger.warn({ err: abortError, key, uploadId }, "Failed to abort a multipart upload after a stream error")
        })
        throw error
      }
    },
  }
  return storage
}
