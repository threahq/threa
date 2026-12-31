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
  responseContentType?: string
}

export interface ObjectContent {
  stream: Readable
  contentLength?: number
  contentRange?: string
}

export interface StorageProvider {
  getObjectSize(key: string): Promise<number>
  objectExists(key: string): Promise<boolean>
  getObjectStat(key: string): Promise<{ sizeBytes: number; etag: string }>
  getSignedDownloadUrl(key: string, options?: SignedDownloadUrlOptions): Promise<string>
  getObject(key: string): Promise<Buffer>
  getObjectRange(key: string, start: number, end: number): Promise<Buffer>
  getObjectStream(key: string): Promise<Readable>
  getObjectContent(key: string, options?: { range?: string }): Promise<ObjectContent>
  putObject(key: string, body: Buffer, contentType: string): Promise<void>
  putObjectFile(key: string, filePath: string, contentType: string): Promise<void>
  copyObject(srcKey: string, destKey: string): Promise<void>
  delete(key: string): Promise<void>
  createMultipartUpload(key: string, contentType: string): Promise<string>
  getSignedUploadPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    contentLength: number,
    expiresIn: number
  ): Promise<string>
  listUploadedParts(key: string, uploadId: string): Promise<UploadedPart[] | null>
  completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<boolean>
  abortMultipartUpload(key: string, uploadId: string): Promise<void>
  putObjectStream(key: string, body: AsyncIterable<Uint8Array>, contentType: string): Promise<void>
}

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

export function createS3Storage(config: S3Config, client: S3Client): StorageProvider {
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
      const { expiresIn = 900, responseContentDisposition, responseContentType } = options ?? {}
      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(responseContentDisposition && { ResponseContentDisposition: responseContentDisposition }),
        ...(responseContentType && { ResponseContentType: responseContentType }),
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
