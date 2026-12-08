import { createHash } from "node:crypto"
import { once } from "node:events"
import { Readable, Writable } from "node:stream"
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { AttachmentSafetyStatuses, StreamConnectionErrorCodes } from "@threahq/types"
import { createAttachmentHandlers } from "./handlers"
import { SharedMessageRepository } from "../messaging"
import { AttachmentReferenceRepository } from "./reference-repository"
import { AttachmentRepository, type AttachmentSearchRow } from "./repository"

function createResponse() {
  const res: any = { locals: {} }
  res.status = mock((code: number) => {
    res.statusCode = code
    return res
  })
  res.json = mock((body: unknown) => {
    res.body = body
    return res
  })
  res.send = mock(() => res)
  return res
}

function buildAttachment(safetyStatus: (typeof AttachmentSafetyStatuses)[keyof typeof AttachmentSafetyStatuses]) {
  return {
    id: "attach_1",
    workspaceId: "ws_1",
    streamId: null,
    messageId: null,
    uploadedBy: "usr_1",
    filename: "test.png",
    mimeType: "image/png",
    sizeBytes: 100,
    storageProvider: "s3",
    storagePath: "ws_1/attach_1/test.png",
    processingStatus: "pending",
    safetyStatus,
    createdAt: new Date(),
  }
}

describe("attachment handlers safety gating", () => {
  // Suite-level cleanup so spies don't leak into later tests if an
  // assertion fails before an inline `mockRestore()` runs.
  afterEach(() => {
    mock.restore()
  })

  it("rejects upload when scanner quarantines the file", async () => {
    const attachmentService = {
      createForUpload: mock(() =>
        Promise.resolve({
          status: "blocked",
          reason: "Attachment is quarantined due to malware scan",
        })
      ),
    } as any

    const streamService = {
      isMember: mock(() => Promise.resolve(true)),
    } as any

    const handlers = createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService,
      storage: {} as any,
      pool: {} as any,
    })
    const res = createResponse()

    await handlers.upload(
      {
        user: { id: "usr_1" },
        workspaceId: "ws_1",
        attachmentId: "attach_1",
        file: {
          key: "ws_1/attach_1/test.png",
          originalname: "test.png",
          mimetype: "image/png",
          size: 100,
        },
      } as any,
      res
    )

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.body).toEqual({ error: "Attachment is quarantined due to malware scan" })
  })

  it("blocks download URL while malware scan is pending", async () => {
    const attachmentService = {
      getById: mock(() => Promise.resolve(buildAttachment(AttachmentSafetyStatuses.PENDING_SCAN))),
      isFromEndedShare: mock(() => Promise.resolve(false)),
      getDownloadUrl: mock(() => Promise.resolve("https://download")),
      getSharingBlockReason: mock(() => "Attachment is pending malware scan"),
    } as any

    const streamService = {
      isMember: mock(() => Promise.resolve(true)),
    } as any

    const handlers = createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService,
      storage: {} as any,
      pool: {} as any,
    })
    const res = createResponse()

    await handlers.getDownloadUrl(
      {
        user: { id: "usr_1" },
        workspaceId: "ws_1",
        params: { attachmentId: "attach_1" },
        query: {},
      } as any,
      res
    )

    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.body).toEqual({ error: "Attachment is pending malware scan" })
    expect(attachmentService.getDownloadUrl).not.toHaveBeenCalled()
  })

  it.each(["getDownloadUrl", "getContent", "getExtraction"] as const)(
    "should refuse %s with SHARE_ENDED after the access check when the file came from a share that has ended",
    async (route) => {
      const attachmentService = {
        getById: mock(() =>
          Promise.resolve({ ...buildAttachment(AttachmentSafetyStatuses.CLEAN), streamId: "stream_1" })
        ),
        isFromEndedShare: mock(() => Promise.resolve(true)),
        getSharingBlockReason: mock(() => null),
      } as any
      const streamService = { tryAccess: mock(() => Promise.resolve(true)) } as any
      const handlers = createAttachmentHandlers({
        attachmentService,
        videoStoryboardService: {} as any,
        streamService,
        storage: {} as any,
        pool: {} as any,
      })

      const refusal = handlers[route](
        { user: { id: "usr_1" }, workspaceId: "ws_1", params: { attachmentId: "attach_1" }, query: {} } as any,
        createResponse()
      )

      await expect(refusal).rejects.toMatchObject({ status: 403, code: StreamConnectionErrorCodes.SHARE_ENDED })
      expect(streamService.tryAccess).toHaveBeenCalledWith("stream_1", "ws_1", "usr_1")
    }
  )

  it("denies download when user has no direct stream access nor share grant nor inline reference", async () => {
    const attachment = {
      ...buildAttachment(AttachmentSafetyStatuses.CLEAN),
      streamId: "str_source",
      messageId: "msg_source",
    }
    const attachmentService = {
      getById: mock(() => Promise.resolve(attachment)),
      isFromEndedShare: mock(() => Promise.resolve(false)),
      getDownloadUrl: mock(() => Promise.resolve("https://download")),
      getSharingBlockReason: mock(() => null),
    } as any
    const streamService = {
      tryAccess: mock(() => Promise.resolve(null)),
    } as any
    const grantSpy = spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set())
    const refSpy = spyOn(AttachmentReferenceRepository, "hasViewerAccessByReference").mockResolvedValue(false)

    const handlers = createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService,
      storage: {} as any,
      pool: {} as any,
    })
    const res = createResponse()

    await handlers.getDownloadUrl(
      {
        user: { id: "usr_1" },
        workspaceId: "ws_1",
        params: { attachmentId: "attach_1" },
        query: {},
      } as any,
      res
    )

    expect(grantSpy).toHaveBeenCalled()
    expect(refSpy).toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.body).toEqual({ error: "Access denied" })
    expect(attachmentService.getDownloadUrl).not.toHaveBeenCalled()
  })

  it("returns download URL when access is granted via an inline attachment reference", async () => {
    const attachment = {
      ...buildAttachment(AttachmentSafetyStatuses.CLEAN),
      streamId: "str_source",
      messageId: "msg_source",
    }
    const attachmentService = {
      getById: mock(() => Promise.resolve(attachment)),
      isFromEndedShare: mock(() => Promise.resolve(false)),
      getDownloadUrl: mock(() => Promise.resolve("https://download")),
      getSharingBlockReason: mock(() => null),
    } as any
    const streamService = {
      tryAccess: mock(() => Promise.resolve(null)),
    } as any
    spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set())
    const refSpy = spyOn(AttachmentReferenceRepository, "hasViewerAccessByReference").mockResolvedValue(true)

    const handlers = createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService,
      storage: {} as any,
      pool: {} as any,
    })
    const res = createResponse()

    await handlers.getDownloadUrl(
      {
        user: { id: "usr_1" },
        workspaceId: "ws_1",
        params: { attachmentId: "attach_1" },
        query: {},
      } as any,
      res
    )

    expect(refSpy).toHaveBeenCalledWith(expect.anything(), "ws_1", "usr_1", "attach_1")
    expect(attachmentService.getDownloadUrl).toHaveBeenCalled()
    expect(res.body).toEqual({ url: "https://download", expiresIn: 900 })
  })

  it("returns download URL when access is granted via a shared-message", async () => {
    const attachment = {
      ...buildAttachment(AttachmentSafetyStatuses.CLEAN),
      streamId: "str_source",
      messageId: "msg_source",
    }
    const attachmentService = {
      getById: mock(() => Promise.resolve(attachment)),
      isFromEndedShare: mock(() => Promise.resolve(false)),
      getDownloadUrl: mock(() => Promise.resolve("https://download")),
      getSharingBlockReason: mock(() => null),
    } as any
    const streamService = {
      tryAccess: mock(() => Promise.resolve(null)),
    } as any
    const grantSpy = spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(
      new Set(["msg_source"])
    )

    const handlers = createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService,
      storage: {} as any,
      pool: {} as any,
    })
    const res = createResponse()

    await handlers.getDownloadUrl(
      {
        user: { id: "usr_1" },
        workspaceId: "ws_1",
        params: { attachmentId: "attach_1" },
        query: {},
      } as any,
      res
    )

    expect(grantSpy).toHaveBeenCalled()
    expect(attachmentService.getDownloadUrl).toHaveBeenCalled()
    expect(res.body).toEqual({ url: "https://download", expiresIn: 900 })
  })

  // persona-context-attachments: a persona file keeps stream_id NULL forever, so
  // the generic serving path must not hand it to anyone but its uploader — else
  // any workspace member holding the id could read another user's private
  // knowledge (or its extracted text). buildAttachment is uploadedBy usr_1.

  it("getDownloadUrl 403s a non-uploader on an unbound (null-stream) attachment", async () => {
    const attachmentService = {
      getById: mock(() => Promise.resolve(buildAttachment(AttachmentSafetyStatuses.CLEAN))),
      isFromEndedShare: mock(() => Promise.resolve(false)),
      getDownloadUrl: mock(() => Promise.resolve("https://download")),
      getSharingBlockReason: mock(() => null),
    } as any
    const handlers = createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService: {} as any,
      storage: {} as any,
      pool: {} as any,
    })
    const res = createResponse()

    await handlers.getDownloadUrl(
      { user: { id: "usr_2" }, workspaceId: "ws_1", params: { attachmentId: "attach_1" }, query: {} } as any,
      res
    )

    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.body).toEqual({ error: "Access denied" })
    expect(attachmentService.getDownloadUrl).not.toHaveBeenCalled()
  })
})

function buildSearchRow(overrides: Partial<AttachmentSearchRow> = {}): AttachmentSearchRow {
  const createdAt = overrides.createdAt ?? new Date("2026-05-01T10:00:00.000Z")
  return {
    id: "attach_a",
    workspaceId: "ws_1",
    streamId: "str_design",
    messageId: "msg_1",
    uploadedBy: "usr_1",
    filename: "logo.png",
    mimeType: "image/png",
    sizeBytes: 1024,
    storageProvider: "s3",
    storagePath: "ws_1/attach_a/logo.png",
    processingStatus: "completed",
    safetyStatus: AttachmentSafetyStatuses.CLEAN,
    e2eOnly: false,
    thumbnailStoragePath: null,
    width: null,
    height: null,
    normalizedAudioStoragePath: null,
    durationMs: null,
    waveform: null,
    createdAt,
    extraction: null,
    streamSlug: "design",
    streamName: "Design",
    streamType: "channel",
    uploaderSlug: "mira",
    uploaderName: "Mira",
    referenceCount: 0,
    docBlockId: null,
    ...overrides,
  }
}

describe("attachment search handler", () => {
  afterEach(() => {
    mock.restore()
  })

  function makeHandlers() {
    const attachmentService = {} as any
    const streamService = {} as any
    return createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService,
      storage: {} as any,
      pool: {} as any,
    })
  }

  it("trims the trailing row and emits a base64url cursor when more pages exist", async () => {
    const t0 = new Date("2026-05-01T12:00:00.000Z")
    const t1 = new Date("2026-05-01T11:00:00.000Z")
    const t2 = new Date("2026-05-01T10:00:00.000Z")
    spyOn(AttachmentRepository, "search").mockResolvedValue([
      buildSearchRow({ id: "attach_a", createdAt: t0 }),
      buildSearchRow({ id: "attach_b", createdAt: t1 }),
      buildSearchRow({ id: "attach_c", createdAt: t2 }),
    ])

    const handlers = makeHandlers()
    const res = createResponse()

    await handlers.search(
      {
        user: { id: "usr_1" },
        workspaceId: "ws_1",
        body: { limit: 2 },
      } as any,
      res
    )

    expect(res.body.items).toHaveLength(2)
    expect(res.body.items.map((row: any) => row.id)).toEqual(["attach_a", "attach_b"])

    expect(typeof res.body.nextCursor).toBe("string")
    const decoded = JSON.parse(Buffer.from(res.body.nextCursor, "base64url").toString("utf8"))
    expect(decoded).toEqual({ c: t1.toISOString(), i: "attach_b" })
  })
})

/**
 * Response double for the streaming content handler: a real Writable so
 * `stream.pipe(res)` works, with the Express helpers the handler touches.
 */
function createStreamingResponse() {
  const chunks: Buffer[] = []
  const res: any = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk))
      // Mirror http.ServerResponse: the first body write flushes the headers.
      res.headersSent = true
      callback()
    },
  })
  res.statusCode = 200
  res.headersSent = false
  res.locals = {}
  res.headers = {} as Record<string, string>
  res.set = mock((name: string, value: string) => {
    res.headers[name.toLowerCase()] = value
    return res
  })
  res.removeHeader = mock((name: string) => {
    delete res.headers[name.toLowerCase()]
  })
  res.status = mock((code: number) => {
    res.statusCode = code
    return res
  })
  res.json = mock((body: unknown) => {
    res.body = body
    return res
  })
  res.sentBytes = () => Buffer.concat(chunks)
  return res
}

function pathEtag(storagePath: string): string {
  return `"${createHash("sha256").update(storagePath).digest("hex")}"`
}

function buildContentStorage(content = "image-bytes") {
  return {
    getObjectContent: mock(async (_key: string, options?: { range?: string }) => ({
      stream: Readable.from([Buffer.from(content)]),
      contentLength: content.length,
      contentRange: options?.range ? `bytes 0-${content.length - 1}/${content.length}` : undefined,
    })),
  } as any
}

function contentRequest(overrides: Record<string, unknown> = {}) {
  return {
    user: { id: "usr_1" },
    workspaceId: "ws_1",
    params: { attachmentId: "attach_1" },
    query: {},
    headers: {},
    ...overrides,
  } as any
}

describe("attachment content handler", () => {
  afterEach(() => {
    mock.restore()
  })

  function makeHandlers({
    attachment = buildAttachment(AttachmentSafetyStatuses.CLEAN),
    storage = buildContentStorage(),
    streamService = { tryAccess: mock(() => Promise.resolve({ id: "str_1" })) } as any,
  }: { attachment?: any; storage?: any; streamService?: any } = {}) {
    const attachmentService = {
      getById: mock(() => Promise.resolve(attachment)),
      isFromEndedShare: mock(() => Promise.resolve(false)),
      getSharingBlockReason: mock(() => null),
    } as any
    return {
      handlers: createAttachmentHandlers({
        attachmentService,
        videoStoryboardService: {} as any,
        streamService,
        storage,
        pool: {} as any,
      }),
      storage,
      attachmentService,
    }
  }

  it("streams the raw object with immutable caching and document-execution hardening", async () => {
    const attachment = buildAttachment(AttachmentSafetyStatuses.CLEAN)
    const { handlers, storage } = makeHandlers({ attachment })
    const res = createStreamingResponse()

    await handlers.getContent(contentRequest(), res)
    await once(res, "finish")

    expect(storage.getObjectContent).toHaveBeenCalledWith("ws_1/attach_1/test.png", { range: undefined })
    expect(res.sentBytes().toString()).toBe("image-bytes")
    expect(res.headers).toMatchObject({
      "content-type": "image/png",
      "cache-control": "private, max-age=31536000, immutable",
      etag: pathEtag("ws_1/attach_1/test.png"),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "accept-ranges": "bytes",
      "content-length": "11",
    })
  })

  it("returns 304 without fetching the object when If-None-Match matches", async () => {
    const { handlers, storage } = makeHandlers()
    const res = createStreamingResponse()

    await handlers.getContent(contentRequest({ headers: { "if-none-match": pathEtag("ws_1/attach_1/test.png") } }), res)

    expect(res.statusCode).toBe(304)
    expect(storage.getObjectContent).not.toHaveBeenCalled()
  })

  it("passes a Range request through and responds 206 with Content-Range", async () => {
    const { handlers, storage } = makeHandlers()
    const res = createStreamingResponse()

    await handlers.getContent(contentRequest({ headers: { range: "bytes=0-10" } }), res)
    await once(res, "finish")

    expect(storage.getObjectContent).toHaveBeenCalledWith("ws_1/attach_1/test.png", { range: "bytes=0-10" })
    expect(res.statusCode).toBe(206)
    expect(res.headers["content-range"]).toBe("bytes 0-10/11")
  })

  it("returns 404 for an attachment outside the request workspace", async () => {
    const { handlers, storage, attachmentService } = makeHandlers({ attachment: null })
    const res = createStreamingResponse()

    await handlers.getContent(contentRequest(), res)

    expect(attachmentService.getById).toHaveBeenCalledWith("ws_1", "attach_1")
    expect(res.statusCode).toBe(404)
    expect(storage.getObjectContent).not.toHaveBeenCalled()
  })

  it("denies content when there is no stream access, share grant, or inline reference", async () => {
    const attachment = {
      ...buildAttachment(AttachmentSafetyStatuses.CLEAN),
      streamId: "str_source",
      messageId: "msg_source",
    }
    spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set())
    spyOn(AttachmentReferenceRepository, "hasViewerAccessByReference").mockResolvedValue(false)
    const { handlers, storage } = makeHandlers({
      attachment,
      streamService: { tryAccess: mock(() => Promise.resolve(null)) } as any,
    })
    const res = createStreamingResponse()

    await handlers.getContent(contentRequest(), res)

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ error: "Access denied" })
    expect(storage.getObjectContent).not.toHaveBeenCalled()
  })

  it("should destroy the response when the object stream errors after headers are sent", async () => {
    let reads = 0
    const failingStream = new Readable({
      read() {
        reads += 1
        if (reads === 1) this.push(Buffer.from("image"))
        else this.destroy(new Error("storage connection reset"))
      },
    })
    const storage = {
      getObjectContent: mock(async () => ({ stream: failingStream, contentLength: 11, contentRange: undefined })),
    } as any
    const { handlers } = makeHandlers({ storage })
    const res = createStreamingResponse()
    res.on("error", () => {})
    const closed = new Promise((resolve) => res.on("close", resolve))

    await handlers.getContent(contentRequest(), res)
    await closed

    expect({
      sent: res.sentBytes().toString(),
      statusCode: res.statusCode,
      erroredWith: res.errored?.message,
    }).toEqual({ sent: "image", statusCode: 200, erroredWith: "storage connection reset" })
  })

  it("serves E2E ciphertext with its placeholder mime type", async () => {
    const attachment = {
      ...buildAttachment(AttachmentSafetyStatuses.E2E_UNSCANNED),
      filename: "encrypted",
      mimeType: "application/octet-stream",
      storagePath: "ws_1/attach_1/encrypted",
    }
    const { handlers, storage } = makeHandlers({ attachment })
    const res = createStreamingResponse()

    await handlers.getContent(contentRequest(), res)
    await once(res, "finish")

    expect(storage.getObjectContent).toHaveBeenCalledWith("ws_1/attach_1/encrypted", { range: undefined })
    expect(res.headers).toMatchObject({
      "content-type": "application/octet-stream",
      "cache-control": "private, max-age=31536000, immutable",
    })
  })
})

describe("attachment handlers delete", () => {
  const request = { user: { id: "usr_1" }, workspaceId: "ws_1", params: { attachmentId: "attach_1" } } as any

  it("should refuse to delete a file a doc holds", async () => {
    const attachmentService = {
      getById: mock(() =>
        Promise.resolve({ ...buildAttachment(AttachmentSafetyStatuses.CLEAN), streamId: "stream_doc" })
      ),
      deleteIfUnbound: mock(() => Promise.resolve({ deleted: false })),
      delete: mock(() => Promise.resolve(true)),
    } as any
    const handlers = createAttachmentHandlers({
      attachmentService,
      videoStoryboardService: {} as any,
      streamService: {} as any,
      storage: {} as any,
      pool: {} as any,
    })
    const res = createResponse()

    await handlers.delete(request, res)

    expect({ status: res.statusCode, unconditionalDeletes: attachmentService.delete.mock.calls.length }).toEqual({
      status: 403,
      unconditionalDeletes: 0,
    })
  })
})
