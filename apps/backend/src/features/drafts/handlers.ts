import { z } from "zod"
import type { Request, Response } from "express"
import { HttpError } from "../../lib/errors"
import { deriveContentMarkdown } from "../messaging"
import type { DraftsService } from "./service"

const contentJsonSchema = z.object({
  type: z.literal("doc"),
  content: z.array(z.any()),
})

const commandSchema = z.object({
  name: z.string().min(1),
  clientActionId: z.string().nullable(),
})

const writeIdSchema = z.string().min(1).max(128)

const upsertSchema = z
  .object({
    scope: z.string().min(1),
    rootStreamId: z.string().min(1).nullable().optional(),
    expectedVersion: z.number().int().min(0),
    writeId: writeIdSchema,
    priorWriteIds: z.array(writeIdSchema).max(64).optional(),
    clientUpdatedAt: z.string().datetime(),
    contentJson: contentJsonSchema.nullable().optional(),
    attachmentIds: z.array(z.string()).optional(),
    command: commandSchema.nullable().optional(),
    contextRefs: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
    ciphertext: z.string().min(1).nullable().optional(),
    envelope: z.unknown().optional(),
    e2eVersion: z.number().int().nullable().optional(),
    stashedAt: z.string().datetime().nullable().optional(),
  })
  .refine((d) => !(d.contentJson && d.ciphertext), {
    message: "A draft carries either plaintext contentJson or an E2E ciphertext, not both",
  })

const resolveSchema = z.object({
  expectedVersion: z.number().int().min(1),
  supersededWriteIds: z.array(writeIdSchema).max(64).optional(),
})

const deleteSchema = z.object({
  supersededWriteIds: z.array(writeIdSchema).max(64).optional(),
})

function parseStashedAt(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined
  return value ? new Date(value) : null
}

interface Dependencies {
  draftsService: DraftsService
}

export function createDraftsHandlers({ draftsService }: Dependencies) {
  return {
    async list(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const drafts = await draftsService.list({ workspaceId, userId })
      res.json({ drafts })
    },

    async upsert(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!

      const parsed = upsertSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid draft upsert request", { status: 400, code: "VALIDATION_ERROR" })
      }
      const data = parsed.data

      const contentJson = data.contentJson ?? null
      const result = await draftsService.upsert({
        workspaceId,
        userId,
        id,
        scope: data.scope,
        rootStreamId: data.rootStreamId ?? null,
        expectedVersion: data.expectedVersion,
        writeId: data.writeId,
        priorWriteIds: data.priorWriteIds ?? [],
        clientUpdatedAt: new Date(data.clientUpdatedAt),
        stashedAt: parseStashedAt(data.stashedAt),
        contentJson,
        contentMarkdown: contentJson ? deriveContentMarkdown(contentJson) : null,
        attachmentIds: data.attachmentIds ?? [],
        command: data.command ?? null,
        contextRefs: data.contextRefs ?? null,
        ciphertext: data.ciphertext ?? null,
        envelope: data.envelope ?? null,
        e2eVersion: data.e2eVersion ?? null,
      })

      res.json(result)
    },

    async resolve(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!

      const parsed = resolveSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid draft resolve request", { status: 400, code: "VALIDATION_ERROR" })
      }

      const result = await draftsService.resolve({
        workspaceId,
        userId,
        id,
        expectedVersion: parsed.data.expectedVersion,
        supersededWriteIds: parsed.data.supersededWriteIds ?? [],
      })
      res.json(result)
    },

    async delete(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const id = req.params.id!

      const parsed = deleteSchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        throw new HttpError("Invalid draft delete request", { status: 400, code: "VALIDATION_ERROR" })
      }

      await draftsService.delete({
        workspaceId,
        userId,
        id,
        supersededWriteIds: parsed.data.supersededWriteIds ?? [],
      })
      res.json({ ok: true })
    },
  }
}
