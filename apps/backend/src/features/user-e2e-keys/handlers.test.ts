import { afterEach, describe, expect, it, mock } from "bun:test"
import type { Request, Response } from "express"
import { createUserE2eKeysHandlers } from "./handlers"
import { HttpError } from "../../lib/errors"
import type { UserE2eKeysService } from "./service"
import type { KdfParams, UserE2eKeySlot } from "./repository"

const KDF_PARAMS: KdfParams = { algorithm: "argon2id", m: 65536, t: 3, p: 1, version: 19 }
const CREATED = new Date("2026-05-26T12:00:00.000Z")
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64")

function fakeRes() {
  const res: Partial<Response> = {}
  res.status = mock((_code: number) => res as Response)
  res.json = mock((_body: unknown) => res as Response)
  res.end = mock(() => res as Response)
  return res as Response
}

function fakeReq(overrides: Partial<Request> = {}): Request {
  return {
    user: { id: "usr_1" },
    workspaceId: "ws_1",
    params: {},
    body: {},
    query: {},
    ...overrides,
  } as unknown as Request
}

function makeService(overrides: Partial<UserE2eKeysService> = {}): UserE2eKeysService {
  return overrides as UserE2eKeysService
}

const KEY = {
  id: "e2ek_01",
  userId: "usr_1",
  workspaceId: "ws_1",
  keyId: "e2ek_01",
  publicKey: Buffer.from([1, 2, 3]),
  createdAt: CREATED,
  revokedAt: null,
}

const PASSKEY_SLOT: UserE2eKeySlot = {
  id: "e2eslot_01",
  workspaceId: "ws_1",
  userId: "usr_1",
  keyId: "e2ek_01",
  kind: "passkey",
  wrappedPrivate: Buffer.from([9, 8, 7]),
  label: "Laptop",
  credentialId: "cred_-1",
  prfSalt: Buffer.from([4, 5, 6]),
  kdfSalt: null,
  kdfParams: null,
  createdAt: CREATED,
}

function bodyOf(res: Response) {
  return (res.json as ReturnType<typeof mock>).mock.calls[0]![0]
}

describe("createUserE2eKeysHandlers.get", () => {
  afterEach(() => mock.restore())

  it("should serialize the key and its slots as base64 when a key is active", async () => {
    const getActive = mock(async () => ({ key: KEY, slots: [PASSKEY_SLOT] }))
    const handlers = createUserE2eKeysHandlers({ userE2eKeysService: makeService({ getActive: getActive as any }) })

    const res = fakeRes()
    await handlers.get(fakeReq(), res)

    expect(getActive).toHaveBeenCalledWith("ws_1", "usr_1")
    expect(bodyOf(res)).toEqual({
      key: { keyId: "e2ek_01", publicKey: b64([1, 2, 3]), createdAt: "2026-05-26T12:00:00.000Z" },
      slots: [
        {
          id: "e2eslot_01",
          kind: "passkey",
          wrappedPrivate: b64([9, 8, 7]),
          createdAt: "2026-05-26T12:00:00.000Z",
          label: "Laptop",
          credentialId: "cred_-1",
          prfSalt: b64([4, 5, 6]),
          kdfSalt: null,
          kdfParams: null,
        },
      ],
    })
  })

  it("should throw 404 when the user has not set up a key", async () => {
    const handlers = createUserE2eKeysHandlers({
      userE2eKeysService: makeService({ getActive: mock(async () => null) as any }),
    })
    await expect(handlers.get(fakeReq(), fakeRes())).rejects.toMatchObject({ status: 404, code: "E2E_KEY_NOT_FOUND" })
  })
})

describe("createUserE2eKeysHandlers.set", () => {
  afterEach(() => mock.restore())

  const validBody = {
    publicKey: b64([1, 2, 3]),
    slots: [
      { kind: "passphrase", wrappedPrivate: b64([9, 8, 7]), kdfSalt: b64([4, 5, 6]), kdfParams: KDF_PARAMS },
      { kind: "recovery", wrappedPrivate: b64([7, 7]), kdfSalt: b64([3, 3]) },
    ],
  }

  it("should decode base64 slots to Buffers when handing off to the service", async () => {
    let captured: any = null
    const setupUserKey = mock(async (input: any) => {
      captured = input
      return { key: KEY, slots: [] }
    })
    const handlers = createUserE2eKeysHandlers({
      userE2eKeysService: makeService({ setupUserKey: setupUserKey as any }),
    })

    const res = fakeRes()
    await handlers.set(fakeReq({ body: validBody }), res)

    expect(captured).toEqual({
      workspaceId: "ws_1",
      userId: "usr_1",
      publicKey: Buffer.from([1, 2, 3]),
      slots: [
        {
          kind: "passphrase",
          wrappedPrivate: Buffer.from([9, 8, 7]),
          kdfSalt: Buffer.from([4, 5, 6]),
          kdfParams: KDF_PARAMS,
        },
        { kind: "recovery", wrappedPrivate: Buffer.from([7, 7]), kdfSalt: Buffer.from([3, 3]) },
      ],
    })
    expect(res.status).toHaveBeenCalledWith(201)
  })

  it("should reject a slot of an unknown kind with a 400", async () => {
    const handlers = createUserE2eKeysHandlers({ userE2eKeysService: makeService() })
    const body = { ...validBody, slots: [{ kind: "pin", wrappedPrivate: b64([1]) }] }
    await expect(handlers.set(fakeReq({ body }), fakeRes())).rejects.toBeInstanceOf(HttpError)
  })
})

describe("createUserE2eKeysHandlers.addSlot", () => {
  afterEach(() => mock.restore())

  it("should pass a decoded passkey slot with its credential id in standard base64 and return it with 201", async () => {
    let captured: any = null
    const addSlot = mock(async (input: any) => {
      captured = input
      return PASSKEY_SLOT
    })
    const handlers = createUserE2eKeysHandlers({ userE2eKeysService: makeService({ addSlot: addSlot as any }) })
    const slot = {
      kind: "passkey",
      wrappedPrivate: b64([9, 8, 7]),
      credentialId: Buffer.from([251, 239, 190, 1]).toString("base64url"),
      prfSalt: b64([4, 5, 6]),
      label: "Laptop",
    }

    const res = fakeRes()
    await handlers.addSlot(fakeReq({ body: { keyId: "e2ek_01", slot } }), res)

    expect(captured).toEqual({
      workspaceId: "ws_1",
      userId: "usr_1",
      keyId: "e2ek_01",
      slot: {
        ...slot,
        wrappedPrivate: Buffer.from([9, 8, 7]),
        credentialId: Buffer.from([251, 239, 190, 1]).toString("base64"),
        prfSalt: Buffer.from([4, 5, 6]),
      },
    })
    expect(res.status).toHaveBeenCalledWith(201)
    expect(bodyOf(res).slot.id).toBe("e2eslot_01")
  })

  it("should reject a passkey slot without a label with a 400", async () => {
    const handlers = createUserE2eKeysHandlers({ userE2eKeysService: makeService() })
    const slot = { kind: "passkey", wrappedPrivate: b64([1]), credentialId: "cred", prfSalt: b64([1]) }
    await expect(handlers.addSlot(fakeReq({ body: { keyId: "e2ek_01", slot } }), fakeRes())).rejects.toBeInstanceOf(
      HttpError
    )
  })
})

describe("createUserE2eKeysHandlers.removeSlot", () => {
  afterEach(() => mock.restore())

  it("should remove the slot named in the path and return 204", async () => {
    const removeSlot = mock(async () => undefined)
    const handlers = createUserE2eKeysHandlers({ userE2eKeysService: makeService({ removeSlot: removeSlot as any }) })

    const res = fakeRes()
    await handlers.removeSlot(fakeReq({ params: { slotId: "e2eslot_01" } }), res)

    expect(removeSlot).toHaveBeenCalledWith({ workspaceId: "ws_1", userId: "usr_1", slotId: "e2eslot_01" })
    expect(res.status).toHaveBeenCalledWith(204)
  })
})

describe("createUserE2eKeysHandlers.revoke", () => {
  afterEach(() => mock.restore())

  it("should revoke the active key and return 204", async () => {
    const revokeActive = mock(async () => undefined)
    const handlers = createUserE2eKeysHandlers({
      userE2eKeysService: makeService({ revokeActive: revokeActive as any }),
    })

    const res = fakeRes()
    await handlers.revoke(fakeReq(), res)

    expect(revokeActive).toHaveBeenCalledWith("ws_1", "usr_1")
    expect(res.status).toHaveBeenCalledWith(204)
    expect(res.end).toHaveBeenCalledTimes(1)
  })
})
