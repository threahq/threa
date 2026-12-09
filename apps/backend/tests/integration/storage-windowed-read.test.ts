import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { createTestStorage } from "./setup"
import { isMissingObjectError, type StorageProvider } from "../../src/lib/storage/s3-client"
import { READ_WINDOW_BYTES } from "../../src/lib/storage/windowed-read"

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

describe("S3 object content", () => {
  let storage: StorageProvider
  const key = `test/windowed-read/${crypto.randomUUID()}`
  const emptyKey = `${key}-empty`
  const stored = randomBytes(2 * READ_WINDOW_BYTES + 4321)
  const size = stored.length

  beforeAll(async () => {
    storage = createTestStorage()
    await storage.putObject(key, stored, "application/octet-stream")
    await storage.putObject(emptyKey, Buffer.alloc(0), "application/octet-stream")
  })

  afterAll(async () => {
    await storage.delete(key)
    await storage.delete(emptyKey)
  })

  async function read(objectKey: string, range?: string) {
    const content = await storage.getObjectContent(objectKey, { range })
    const chunks: Uint8Array[] = []
    for await (const chunk of content.stream) chunks.push(chunk)
    return {
      contentLength: content.contentLength,
      contentRange: content.contentRange,
      sha256: sha256(Buffer.concat(chunks)),
    }
  }

  const slice = (start: number, end: number) => ({
    contentLength: end - start + 1,
    contentRange: `bytes ${start}-${end}/${size}`,
    sha256: sha256(stored.subarray(start, end + 1)),
  })
  const whole = { contentLength: size, contentRange: undefined, sha256: sha256(stored) }

  test.each([
    ["the whole object when no range is asked for", undefined, whole],
    [
      "a slice that crosses a window boundary",
      `bytes=${READ_WINDOW_BYTES - 1000}-${READ_WINDOW_BYTES + 999}`,
      slice(READ_WINDOW_BYTES - 1000, READ_WINDOW_BYTES + 999),
    ],
    [
      "everything from an offset when the range has no end",
      `bytes=${READ_WINDOW_BYTES}-`,
      slice(READ_WINDOW_BYTES, size - 1),
    ],
    ["the tail when the range is a suffix", "bytes=-1000", slice(size - 1000, size - 1)],
    [
      "up to the last byte when the range ends past the object",
      `bytes=${size - 10}-${size + 5000}`,
      slice(size - 10, size - 1),
    ],
    ["the whole object when the range lists several slices", "bytes=0-1,5-9", whole],
  ])("should return %s", async (_case, range, expected) => {
    expect(await read(key, range)).toEqual(expected)
  })

  test("should fail the read when the object is replaced between windows", async () => {
    const replacedKey = `${key}-replaced`
    await storage.putObject(replacedKey, stored, "application/octet-stream")
    try {
      const content = await storage.getObjectContent(replacedKey)
      const reading = (async () => {
        let received = 0
        for await (const chunk of content.stream) {
          if (received === 0) await storage.putObject(replacedKey, randomBytes(size), "application/octet-stream")
          received += chunk.length
        }
        return received
      })()
      await expect(reading).rejects.toThrow()
    } finally {
      await storage.delete(replacedKey)
    }
  })

  test("should reject a missing key with an error that reads as missing", async () => {
    const failure = await storage.getObjectStream(`${key}-missing`).then(
      () => null,
      (error: unknown) => error
    )

    expect({ rejected: failure !== null, missing: isMissingObjectError(failure) }).toEqual({
      rejected: true,
      missing: true,
    })
  })
})
