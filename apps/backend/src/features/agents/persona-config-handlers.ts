import { z } from "zod"
import type { Request, Response } from "express"
import {
  personaConfigPatchSchema,
  personaCustomConfigSchema,
  PERSONA_NAME_MAX_CHARS,
  WORKSPACE_PERMISSION_SCOPES,
} from "@threahq/types"
import { HttpError } from "../../lib/errors"
import { logger } from "../../lib/logger"
import { isMissingObjectError } from "../../lib/storage/s3-client"
import { sessionHasPermission } from "../../middleware/workspace-permission"
import { validateRequest } from "@threahq/backend-common"
import { getVisibleBuiltInAgentConfig } from "./built-in-agents"
import type { PersonaCaller, PersonaConfigService } from "./persona-config-service"
import type { AvatarService } from "../workspaces"

interface Dependencies {
  personaConfigService: PersonaConfigService
  avatarService: AvatarService
}

const putOverrideSchema = z.object({
  patch: personaConfigPatchSchema,
  expectedUpdatedAt: z.string().nullable(),
})

const putDraftSchema = z.object({
  patch: personaConfigPatchSchema,
})

const restoreRevisionSchema = z.object({
  expectedUpdatedAt: z.string().nullable(),
})

const forkPersonaSchema = z.object({
  sourcePersonaId: z.string().min(1).nullable(),
  name: z.string().min(1).max(PERSONA_NAME_MAX_CHARS),
  scope: z.enum(["workspace", "personal"]).default("workspace"),
})

function resolveCaller(req: Request): PersonaCaller {
  return { userId: req.user!.id, isAdmin: sessionHasPermission(req, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN) }
}

const putCustomSchema = z.object({
  config: personaCustomConfigSchema,
  expectedUpdatedAt: z.string().nullable(),
})

const attachmentParamsSchema = z.object({
  attachmentId: z.string().min(1),
})

const bindAttachmentSchema = z.object({
  attachmentId: z.string().min(1),
})

const attachFromExistingSchema = z.object({
  sourceAttachmentId: z.string().min(1),
})

function personaNotFound(): HttpError {
  return new HttpError("Persona not found", { status: 404, code: "PERSONA_NOT_FOUND" })
}

function overrideConflict(current: unknown): HttpError {
  return new HttpError("Persona override was modified by someone else", {
    status: 409,
    code: "PERSONA_OVERRIDE_CONFLICT",
    details: { current },
  })
}

export function createPersonaConfigHandlers({ personaConfigService, avatarService }: Dependencies) {
  return {
    async list(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personas = await personaConfigService.listVisible(workspaceId)
      res.json({ personas })
    },

    async getConfig(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const config = await personaConfigService.getConfig(workspaceId, personaId, resolveCaller(req))
      if (!config) throw personaNotFound()
      res.json(config)
    },

    async putOverride(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!
      const callerId = req.user!.id

      if (!getVisibleBuiltInAgentConfig(personaId)) throw personaNotFound()

      const { patch, expectedUpdatedAt } = validateRequest(putOverrideSchema, req.body)

      const result = await personaConfigService.setOverride(workspaceId, personaId, patch, expectedUpdatedAt, callerId)
      if (result.outcome === "conflict") throw overrideConflict(result.current)

      res.json({ persona: result.persona, updatedAt: result.updatedAt })
    },

    async create(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const { sourcePersonaId, name, scope } = validateRequest(forkPersonaSchema, req.body)

      const persona = await personaConfigService.forkPersona(
        workspaceId,
        sourcePersonaId,
        name,
        scope,
        resolveCaller(req)
      )
      res.status(201).json({ persona })
    },

    async update(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const { config, expectedUpdatedAt } = validateRequest(putCustomSchema, req.body)

      const result = await personaConfigService.updateCustom(
        workspaceId,
        personaId,
        config,
        expectedUpdatedAt,
        resolveCaller(req)
      )
      if (result.outcome === "conflict") throw overrideConflict(result.current)

      res.json({ persona: result.persona, updatedAt: result.updatedAt })
    },

    async archive(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const persona = await personaConfigService.setCustomStatus(workspaceId, personaId, "archived", resolveCaller(req))
      res.json({ persona })
    },

    async unarchive(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const persona = await personaConfigService.setCustomStatus(workspaceId, personaId, "active", resolveCaller(req))
      res.json({ persona })
    },

    async listArchived(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personas = await personaConfigService.listArchived(workspaceId, resolveCaller(req))
      res.json({ personas })
    },

    async listRevisions(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const revisions = await personaConfigService.listRevisions(workspaceId, personaId, resolveCaller(req))
      res.json({ revisions })
    },

    async restoreRevision(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!
      const revisionId = req.params.revisionId!

      const { expectedUpdatedAt } = validateRequest(restoreRevisionSchema, req.body)

      const result = await personaConfigService.restoreRevision(
        workspaceId,
        personaId,
        revisionId,
        expectedUpdatedAt,
        resolveCaller(req)
      )
      if (result.outcome === "conflict") throw overrideConflict(result.current)

      res.json({ persona: result.persona, updatedAt: result.updatedAt })
    },

    async putDraft(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const { patch } = validateRequest(putDraftSchema, req.body)

      const draft = await personaConfigService.saveDraft(workspaceId, personaId, resolveCaller(req), patch)
      res.json({ draft })
    },

    async deleteDraft(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      await personaConfigService.discardDraft(workspaceId, personaId, resolveCaller(req))
      res.status(204).end()
    },

    async createTestStream(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const result = await personaConfigService.ensureTestStream(workspaceId, personaId, resolveCaller(req))
      res.json(result)
    },

    async uploadAvatar(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!
      const caller = resolveCaller(req)

      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" })
      }

      const rawS3Key = await avatarService.uploadRawForPersona({
        buffer: req.file.buffer,
        workspaceId,
        personaId,
      })
      const basePath = avatarService.rawKeyToBasePath(rawS3Key)
      const images = await avatarService.processImages(req.file.buffer)
      await avatarService.uploadImages(basePath, images)
      avatarService.deleteRawFile(rawS3Key)

      let result
      try {
        result = await personaConfigService.setCustomAvatar(workspaceId, personaId, basePath, caller)
      } catch (error) {
        avatarService.deleteAvatarFiles(basePath)
        throw error
      }

      if (result.previousAvatarUrl) {
        avatarService.deleteAvatarFiles(result.previousAvatarUrl)
      }
      res.json({ persona: result.persona, updatedAt: result.updatedAt })
    },

    async bindAttachment(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const { attachmentId } = validateRequest(bindAttachmentSchema, req.body)

      const attachment = await personaConfigService.bindAttachment(
        workspaceId,
        personaId,
        resolveCaller(req),
        attachmentId
      )
      res.status(201).json({ attachment })
    },

    async attachFromExisting(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const { sourceAttachmentId } = validateRequest(attachFromExistingSchema, req.body)

      const attachment = await personaConfigService.attachFromExisting(
        workspaceId,
        personaId,
        resolveCaller(req),
        sourceAttachmentId
      )
      res.status(201).json({ attachment })
    },

    async deleteAttachment(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!
      const { attachmentId } = validateRequest(attachmentParamsSchema, req.params)

      await personaConfigService.removeAttachment(workspaceId, personaId, attachmentId, resolveCaller(req))
      res.status(204).end()
    },

    async removeAvatar(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const personaId = req.params.personaId!

      const result = await personaConfigService.setCustomAvatar(workspaceId, personaId, null, resolveCaller(req))
      if (result.previousAvatarUrl) {
        avatarService.deleteAvatarFiles(result.previousAvatarUrl)
      }
      res.json({ persona: result.persona, updatedAt: result.updatedAt })
    },

    async serveAvatarFile(req: Request, res: Response) {
      const { workspaceId, personaId, file } = req.params
      if (!workspaceId || !personaId || !file) {
        return res.status(404).end()
      }

      try {
        const stream = await avatarService.streamPersonaAvatarFile({ workspaceId, personaId, file })
        if (!stream) return res.status(404).end()

        res.set("Content-Type", "image/webp")
        res.set("Cache-Control", "public, max-age=31536000, immutable")
        stream.on("error", () => {
          if (!res.headersSent) {
            res.status(500).end()
          } else {
            res.end()
          }
        })
        stream.pipe(res)
      } catch (err) {
        if (!isMissingObjectError(err)) logger.error({ err, workspaceId, file }, "Avatar file could not be opened")
        return res.status(404).end()
      }
    },
  }
}
