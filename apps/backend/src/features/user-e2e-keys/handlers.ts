import { z } from "zod"
import type { Request, Response } from "express"
import { validateRequest } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"
import type { UserE2eKeyRing, UserE2eKeysService } from "./service"
import type { NewUserE2eKeySlot, UserE2eKeySlot } from "./repository"

const BASE64_MAX = 4096
const base64String = z.base64().min(1).max(BASE64_MAX)
const credentialIdString = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9+/_-]+={0,2}$/)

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

const newSlotSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("passkey"),
    wrappedPrivate: base64String,
    credentialId: credentialIdString,
    prfSalt: base64String,
    label: z.string().trim().min(1).max(100),
  }),
  z.object({
    kind: z.literal("passphrase"),
    wrappedPrivate: base64String,
    kdfSalt: base64String,
    kdfParams: kdfParamsSchema,
  }),
  z.object({
    kind: z.literal("recovery"),
    wrappedPrivate: base64String,
    kdfSalt: base64String,
  }),
])

const setupUserKeySchema = z.object({
  publicKey: base64String,
  slots: z.array(newSlotSchema).min(1).max(32),
})

const addSlotSchema = z.object({
  keyId: z.string().min(1).max(64),
  slot: newSlotSchema,
})

const slotParamsSchema = z.object({ slotId: z.string().min(1).max(64) })

interface Dependencies {
  userE2eKeysService: UserE2eKeysService
}

function canonicalCredentialId(credentialId: string): string {
  const canonical = Buffer.from(credentialId.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("base64")
  if (!canonical) {
    throw new HttpError("Passkey credential id is empty", { status: 400, code: "VALIDATION_ERROR" })
  }
  return canonical
}

function decodeSlot(slot: z.infer<typeof newSlotSchema>): NewUserE2eKeySlot {
  const wrappedPrivate = Buffer.from(slot.wrappedPrivate, "base64")
  switch (slot.kind) {
    case "passkey":
      return {
        kind: "passkey",
        wrappedPrivate,
        credentialId: canonicalCredentialId(slot.credentialId),
        prfSalt: Buffer.from(slot.prfSalt, "base64"),
        label: slot.label,
      }
    case "passphrase":
      return {
        kind: "passphrase",
        wrappedPrivate,
        kdfSalt: Buffer.from(slot.kdfSalt, "base64"),
        kdfParams: slot.kdfParams,
      }
    case "recovery":
      return { kind: "recovery", wrappedPrivate, kdfSalt: Buffer.from(slot.kdfSalt, "base64") }
  }
}

function serializeSlot(slot: UserE2eKeySlot) {
  return {
    id: slot.id,
    kind: slot.kind,
    wrappedPrivate: slot.wrappedPrivate.toString("base64"),
    createdAt: slot.createdAt.toISOString(),
    label: slot.label,
    credentialId: slot.credentialId,
    prfSalt: slot.prfSalt?.toString("base64") ?? null,
    kdfSalt: slot.kdfSalt?.toString("base64") ?? null,
    kdfParams: slot.kdfParams,
  }
}

function serializeRing({ key, slots }: UserE2eKeyRing) {
  return {
    key: { keyId: key.keyId, publicKey: key.publicKey.toString("base64"), createdAt: key.createdAt.toISOString() },
    slots: slots.map(serializeSlot),
  }
}

export function createUserE2eKeysHandlers({ userE2eKeysService }: Dependencies) {
  return {
    async get(req: Request, res: Response) {
      const ring = await userE2eKeysService.getActive(req.workspaceId!, req.user!.id)
      if (!ring) {
        throw new HttpError("E2E key not set up", { status: 404, code: "E2E_KEY_NOT_FOUND" })
      }
      res.json(serializeRing(ring))
    },

    async set(req: Request, res: Response) {
      const body = validateRequest(setupUserKeySchema, req.body)
      const ring = await userE2eKeysService.setupUserKey({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        publicKey: Buffer.from(body.publicKey, "base64"),
        slots: body.slots.map(decodeSlot),
      })
      res.status(201).json(serializeRing(ring))
    },

    async addSlot(req: Request, res: Response) {
      const body = validateRequest(addSlotSchema, req.body)
      const slot = await userE2eKeysService.addSlot({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        keyId: body.keyId,
        slot: decodeSlot(body.slot),
      })
      res.status(201).json({ slot: serializeSlot(slot) })
    },

    async removeSlot(req: Request, res: Response) {
      const { slotId } = validateRequest(slotParamsSchema, req.params)
      await userE2eKeysService.removeSlot({ workspaceId: req.workspaceId!, userId: req.user!.id, slotId })
      res.status(204).end()
    },

    async revoke(req: Request, res: Response) {
      await userE2eKeysService.revokeActive(req.workspaceId!, req.user!.id)
      res.status(204).end()
    },
  }
}
