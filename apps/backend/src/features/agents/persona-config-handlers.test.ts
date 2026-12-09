import { afterEach, describe, expect, it, mock } from "bun:test"
import express, { type Request, type Response } from "express"
import { Readable } from "node:stream"
import type { AddressInfo } from "node:net"
import { createPersonaConfigHandlers } from "./persona-config-handlers"
import { ARIADNE_AGENT_ID } from "./built-in-agents"
import type { PersonaConfigService } from "./persona-config-service"
import type { AvatarService } from "../workspaces"
import { HttpError } from "../../lib/errors"

function fakeReq(overrides: Partial<{ params: object; body: object; user: object }> = {}): Request {
  return {
    user: { id: "usr_1", role: "admin" },
    workspaceId: "workspace_1",
    params: { personaId: ARIADNE_AGENT_ID },
    body: {},
    ...overrides,
  } as unknown as Request
}

function fakeRes() {
  const res = {
    statusCode: 200,
    body: null as unknown,
    headersSent: false,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload
      return this
    },
    set(key: string, value: string) {
      this.headers[key] = value
      return this
    },
    end() {
      return this
    },
  }
  return res as typeof res & Response
}

function makeHandlers(service: Partial<PersonaConfigService>, avatarService: Partial<AvatarService> = {}) {
  return createPersonaConfigHandlers({
    personaConfigService: service as PersonaConfigService,
    avatarService: avatarService as AvatarService,
  })
}

describe("persona config handlers", () => {
  afterEach(() => mock.restore())

  it("PUT override rejects a patch carrying a status key (v1 can't disable Ariadne)", async () => {
    const handlers = makeHandlers({})

    const req = fakeReq({ body: { patch: { status: "disabled" }, expectedUpdatedAt: null } })
    await expect(handlers.putOverride(req, fakeRes())).rejects.toMatchObject({ status: 400 })
  })

  it("PUT override surfaces an optimistic-concurrency conflict as 409 with details.current", async () => {
    const current = { patch: { name: "Theirs" }, updatedAt: "2026-07-02T00:00:00.000Z" }
    const setOverride = mock(async () => ({ outcome: "conflict" as const, current }))
    const handlers = makeHandlers({ setOverride } as unknown as Partial<PersonaConfigService>)

    const req = fakeReq({ body: { patch: { name: "Mine" }, expectedUpdatedAt: "2026-07-01T00:00:00.000Z" } })
    await expect(handlers.putOverride(req, fakeRes())).rejects.toMatchObject({
      status: 409,
      code: "PERSONA_OVERRIDE_CONFLICT",
      details: { current },
    })
  })

  it("resolves a non-admin member as isAdmin: false at the handler boundary", async () => {
    const persona = { id: "persona_x", slug: "helper", name: "Helper", kind: "personal" }
    const setCustomStatus = mock(async () => persona)
    const res = fakeRes()

    await makeHandlers({ setCustomStatus } as unknown as Partial<PersonaConfigService>).archive(
      fakeReq({ params: { personaId: "persona_x" }, user: { id: "usr_1", role: "member" } }),
      res
    )

    expect(setCustomStatus).toHaveBeenCalledWith("workspace_1", "persona_x", "archived", {
      userId: "usr_1",
      isAdmin: false,
    })
  })
})

describe("persona config avatar handlers", () => {
  afterEach(() => mock.restore())

  const CUSTOM_ID = "persona_custom_1"

  function avatarReq(overrides: { params?: object; file?: unknown } = {}): Request {
    return {
      user: { id: "usr_1", role: "admin" },
      workspaceId: "workspace_1",
      params: { personaId: CUSTOM_ID },
      body: {},
      ...overrides,
    } as unknown as Request
  }

  it("POST avatar cleans up the orphaned processed files when the write is rejected (non-custom)", async () => {
    const setCustomAvatar = mock(async () => {
      throw new HttpError("This action is only available for custom personas", {
        status: 400,
        code: "PERSONA_NOT_CUSTOM",
      })
    })
    const uploadRawForPersona = mock(async () => "avatars/workspace_1/personas/persona_custom_1/222.original")
    const rawKeyToBasePath = mock((k: string) => k.replace(/\.original$/, ""))
    const processImages = mock(async () => new Map())
    const uploadImages = mock(async () => {})
    const deleteRawFile = mock(async () => {})
    const deleteAvatarFiles = mock(async () => {})

    const handlers = makeHandlers({ setCustomAvatar } as unknown as Partial<PersonaConfigService>, {
      uploadRawForPersona,
      rawKeyToBasePath,
      processImages,
      uploadImages,
      deleteRawFile,
      deleteAvatarFiles,
    })

    await expect(
      handlers.uploadAvatar(avatarReq({ file: { buffer: Buffer.from("img") } }), fakeRes())
    ).rejects.toMatchObject({
      code: "PERSONA_NOT_CUSTOM",
    })
    expect(deleteAvatarFiles).toHaveBeenCalledWith("avatars/workspace_1/personas/persona_custom_1/222")
  })

  it("POST attachment 400s when the body has no attachmentId (INV-55)", async () => {
    const bindAttachment = mock(async () => ({}) as never)
    const handlers = makeHandlers({ bindAttachment } as unknown as Partial<PersonaConfigService>)

    await expect(
      handlers.bindAttachment(fakeReq({ params: { personaId: CUSTOM_ID }, body: {} }), fakeRes())
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" })
    expect(bindAttachment).not.toHaveBeenCalled()
  })
})

describe("persona avatar file serving", () => {
  it("should abort the connection instead of completing the response when storage fails mid-stream", async () => {
    const handlers = makeHandlers(
      {},
      {
        streamPersonaAvatarFile: async () => {
          const stream = new Readable({ read() {} })
          stream.push(Buffer.from("partial"))
          setTimeout(() => stream.destroy(new Error("storage connection reset")), 10)
          return stream
        },
      }
    )
    const app = express()
    app.get("/:workspaceId/:personaId/:file", (req, res) => handlers.serveAvatarFile(req, res))
    const server = app.listen(0)
    try {
      const { port } = server.address() as AddressInfo
      const response = await fetch(`http://127.0.0.1:${port}/workspace_1/persona_1/avatar_256.webp`)

      await expect(response.arrayBuffer()).rejects.toThrow()
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})
