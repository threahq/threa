import type { Request, Response } from "express"
import { HttpError, validateRequest } from "@threahq/backend-common"
import { BotTypes, type CreateIncomingWebhookResponse, type IncomingWebhook } from "@threahq/types"
import {
  botWebhookParamsSchema,
  createBotWebhookSchema,
  resolveWorkspaceUserActorId,
  updateBotWebhookSchema,
} from "../public-api"
import type { IncomingWebhookRow } from "./repository"
import type { IncomingWebhookService } from "./service"

function serializeWebhook(row: IncomingWebhookRow): IncomingWebhook {
  return {
    id: row.id,
    botId: row.botId,
    streamId: row.streamId,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  }
}

function requireActorId(req: Request): string {
  const actorId = resolveWorkspaceUserActorId(req)
  if (!actorId) {
    throw new HttpError("Only a user API key can manage webhooks", { status: 403, code: "USER_KEY_REQUIRED" })
  }
  return actorId
}
export function createIncomingWebhookHandlers({
  incomingWebhookService,
}: {
  incomingWebhookService: IncomingWebhookService
}) {
  return {
    async list(req: Request, res: Response) {
      const rows = await incomingWebhookService.listByBot(req.workspaceId!, req.bot!.id)
      res.json({ data: rows.map(serializeWebhook) })
    },

    async create(req: Request, res: Response) {
      if (req.bot!.archivedAt) {
        throw new HttpError("Bot is archived", { status: 409, code: "BOT_ARCHIVED" })
      }

      const createdBy = requireActorId(req)
      const data = validateRequest(createBotWebhookSchema, req.body)
      const { row, secret } = await incomingWebhookService.create({
        workspaceId: req.workspaceId!,
        botId: req.bot!.id,
        streamId: data.streamId,
        name: data.name,
        createdBy,
        createdByKeyId: req.userApiKey?.id ?? null,
        ...(req.bot!.type === BotTypes.PERSONAL && { personalOwnerId: createdBy }),
      })

      const payload: CreateIncomingWebhookResponse = { webhook: serializeWebhook(row), secret }
      res.status(201).json({ data: payload })
    },

    async update(req: Request, res: Response) {
      const actorId = requireActorId(req)
      const { hookId } = validateRequest(botWebhookParamsSchema, req.params)
      const data = validateRequest(updateBotWebhookSchema, req.body)
      const row = await incomingWebhookService.update({
        workspaceId: req.workspaceId!,
        botId: req.bot!.id,
        id: hookId,
        actorId,
        ...(req.bot!.type === BotTypes.PERSONAL && { personalOwnerId: actorId }),
        ...(data.name !== undefined && { name: data.name }),
        ...(data.streamId !== undefined && { streamId: data.streamId }),
      })

      res.json({ data: serializeWebhook(row) })
    },

    async revoke(req: Request, res: Response) {
      const { hookId } = validateRequest(botWebhookParamsSchema, req.params)
      await incomingWebhookService.revoke(req.workspaceId!, req.bot!.id, hookId)
      res.status(204).send()
    },
  }
}
