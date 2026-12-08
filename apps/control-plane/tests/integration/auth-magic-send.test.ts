import { describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { AuthService } from "@threahq/backend-common"
import { createControlPlaneAuthHandlers } from "../../src/features/auth/handlers"

describe("createControlPlaneAuthHandlers.magicSend", () => {
  test("should reply 200 to a magic-code request when no user has the email", async () => {
    const authService = {
      sendMagicAuthCode: async () => ({ ok: false, reason: "send_failed" }),
    } as unknown as AuthService
    const handlers = createControlPlaneAuthHandlers({ authService } as unknown as Parameters<
      typeof createControlPlaneAuthHandlers
    >[0])
    let reply: { status: number; body: unknown } = { status: 200, body: undefined }
    const res = {
      status(code: number) {
        reply = { ...reply, status: code }
        return res
      },
      json(body: unknown) {
        reply = { ...reply, body }
        return res
      },
    } as unknown as Response

    await handlers.magicSend({ body: { email: "nobody@example.com" } } as Request, res)

    expect(reply).toEqual({ status: 200, body: { ok: true } })
  })
})
