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
  NoSuchUpload,
  NotFound,
  type S3ClientConfig,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import type { S3Config } from "../env"

export interface SignedDownloadUrlOptions {
  expiresIn?: number
  responseContentDisposition?: string
}

export interface ObjectContent {
  stream: Readable
  contentLength?: number
  /** Set when the request carried a Range header — the S3 Content-Range of the partial response. */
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
}

export interface UploadedPart {
  partNumber: number
  sizeBytes: number
  etag: string
}

/**
 * Creates an S3 storage provider for download URLs and deletions.
 * Uploads are handled by multer-s3 middleware (streaming, no temp files).
 */
export function createS3Storage(config: S3Config): StorageProvider {
  const clientConfig: S3ClientConfig = {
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
  const client = new S3Client(clientConfig)
  // The default checksum mode bakes an empty-body CRC32 into presigned upload URLs, so every PUT fails BadDigest.
  const uploadPresignClient = new S3Client({ ...clientConfig, requestChecksumCalculation: "WHEN_REQUIRED" })

  return {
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
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(options?.range && { Range: options.range }),
      })
      const response = await client.send(command)

      if (!response.Body) {
        throw new Error(`No body in S3 response for key: ${key}`)
      }

      return {
        stream: response.Body as Readable,
        contentLength: response.ContentLength,
        contentRange: response.ContentRange,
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
      // SeaweedFS lists a re-uploaded part number once per upload; the last entry is the live one.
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
  }
}
