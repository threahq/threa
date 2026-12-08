import { describe, expect, it, mock } from "bun:test"
import { Readable } from "node:stream"
import { AvatarService } from "./avatar-service"
import type { StorageProvider } from "../../lib/storage/s3-client"

function fakeStorage(overrides: Partial<StorageProvider> = {}) {
  const putObject = mock(async () => {})
  const getObjectStream = mock(async () => Readable.from(["bytes"]))
  const storage = {
    putObject,
    getObjectStream,
    delete: mock(async () => {}),
    getObject: mock(async () => Buffer.from("")),
    getObjectSize: mock(async () => 0),
    getObjectStat: mock(async () => ({ sizeBytes: 0, etag: "e" })),
    getObjectRange: mock(async () => Buffer.from("")),
    getObjectContent: mock(async () => ({}) as never),
    ...overrides,
  } as unknown as StorageProvider
  return { storage, putObject, getObjectStream }
}

describe("AvatarService persona variants", () => {
  it("streamPersonaAvatarFile rejects a filename outside the read pattern (no S3 read)", async () => {
    const { storage, getObjectStream } = fakeStorage()
    const service = new AvatarService(storage)

    for (const bad of ["../../etc/passwd", "1720000000000.512.webp", "foo.256.webp", "1720000000000.256.png"]) {
      expect(
        await service.streamPersonaAvatarFile({ workspaceId: "workspace_1", personaId: "persona_custom_1", file: bad })
      ).toBeNull()
    }
    expect(getObjectStream).not.toHaveBeenCalled()
  })

  it("uploadImages rejects a base path that would produce an unservable filename", async () => {
    const { storage } = fakeStorage()
    const service = new AvatarService(storage)
    // A base path whose final segment isn't the numeric timestamp the read
    // pattern expects must be caught before it writes an unreadable object.
    await expect(
      service.uploadImages("avatars/workspace_1/personas/p/notatimestamp", new Map([[256, Buffer.from("x")]]))
    ).rejects.toThrow(/doesn't match read pattern/)
  })
})
