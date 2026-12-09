import { z } from "zod"
import type { Request, Response } from "express"
import { HttpError } from "../../lib/errors"
import type { UserE2eKeysService } from "./service"

const BASE64_MAX = 4096
const base64String = z.base64().min(1).max(BASE64_MAX)

const kdfParamsSchema = z.object({
  algorithm: z.literal("argon2id"),
  m: z
    .number()
    .int()
    .min(1024)
    .max(1024 * 1024),
  t: z.number().int().min(1).max(64),
  p: z.number().int().min(1).max(16),
  version: z.number().int().min(1).max(255),
})

const setUserKeySchema = z.object({
  publicKey: base64String,
  encryptedPrivateBundle: base64String,
  kdfSalt: base64String,
  kdfParams: kdfParamsSchema,
})

interface Dependencies {
  userE2eKeysService: UserE2eKeysService
}

function serializeKey(key: {
  keyId: string
  publicKey: Buffer
  encryptedPrivateBundle: Buffer
  kdfSalt: Buffer
  kdfParams: unknown
  createdAt: Date
}) {
  return {
    keyId: key.keyId,
    publicKey: key.publicKey.toString("base64"),
    encryptedPrivateBundle: key.encryptedPrivateBundle.toString("base64"),
    kdfSalt: key.kdfSalt.toString("base64"),
    kdfParams: key.kdfParams,
    createdAt: key.createdAt.toISOString(),
  }
}

export function createUserE2eKeysHandlers({ userE2eKeysService }: Dependencies) {
  return {
    async get(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const key = await userE2eKeysService.getActive(workspaceId, userId)
      if (!key) {
        throw new HttpError("E2E key not set up", { status: 404, code: "E2E_KEY_NOT_FOUND" })
      }

      res.json({ key: serializeKey(key) })
    },

    async set(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const parsed = setUserKeySchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid E2E key payload", {
          status: 400,
          code: "VALIDATION_ERROR",
        })
      }

      const result = await userE2eKeysService.setUserKey({
        workspaceId,
        userId,
        publicKey: Buffer.from(parsed.data.publicKey, "base64"),
        encryptedPrivateBundle: Buffer.from(parsed.data.encryptedPrivateBundle, "base64"),
        kdfSalt: Buffer.from(parsed.data.kdfSalt, "base64"),
        kdfParams: parsed.data.kdfParams,
      })

      res.status(result.rotated ? 200 : 201).json({
        key: serializeKey(result.key),
        rotated: result.rotated,
      })
    },

    async revoke(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      await userE2eKeysService.revokeActive(workspaceId, userId)
      res.status(204).end()
    },
  }
}

export { setUserKeySchema }
