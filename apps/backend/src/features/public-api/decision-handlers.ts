import type { Request, Response } from "express"
import { HttpError, validateRequest } from "@threahq/backend-common"
import { serializeDecisionRequest, type DecisionRequestRecord, type DecisionService } from "../decisions"
import { approvalIdParamSchema, createDecisionSchema } from "./schemas"

interface DecisionPublicApiDeps {
  decisionService: DecisionService
}

export function createDecisionPublicApi({ decisionService }: DecisionPublicApiDeps) {
  function requireBotId(req: Request): string {
    const botId = req.botApiKey?.botId
    if (!botId) {
      throw new HttpError("A decision is opened by a running bot; use a bot key", {
        status: 400,
        code: "USER_KEY_CANNOT_REQUEST_DECISION",
      })
    }
    return botId
  }

  async function loadOwnDecision(req: Request, botId: string): Promise<DecisionRequestRecord> {
    const decision = await decisionService.getById({ workspaceId: req.workspaceId!, id: req.params.id! })
    if (!decision || decision.requesterBotId !== botId) {
      throw new HttpError("Decision not found", { status: 404, code: "NOT_FOUND" })
    }
    return decision
  }

  return {
    async createDecision(req: Request, res: Response) {
      const botId = requireBotId(req)
      const body = validateRequest(createDecisionSchema, req.body)
      const decision = await decisionService.request({
        workspaceId: req.workspaceId!,
        streamId: req.params.streamId!,
        botId,
        runtimeSessionId: body.runtimeSessionId,
        invocationId: body.invocationId,
        decisionId: body.decisionId,
        title: body.title,
        bodyMarkdown: body.bodyMarkdown,
        options: body.options,
        sealed: body.sealed,
        allowNote: body.allowNote,
        externalRef: body.externalRef,
        expiresAt: body.expiresInMs === undefined ? undefined : new Date(Date.now() + body.expiresInMs),
      })
      res.json({ data: serializeDecisionRequest(decision) })
    },

    async cancelDecision(req: Request, res: Response) {
      const botId = requireBotId(req)
      const decision = await loadOwnDecision(req, botId)
      const cancelled = await decisionService.cancel({ workspaceId: decision.workspaceId, id: decision.id })
      res.json({ data: serializeDecisionRequest(cancelled ?? decision) })
    },

    async getDecision(req: Request, res: Response) {
      const botId = requireBotId(req)
      res.json({ data: serializeDecisionRequest(await loadOwnDecision(req, botId)) })
    },

    async getApproval(req: Request, res: Response) {
      const { approvalId } = validateRequest(approvalIdParamSchema, req.params)
      const apiKeyId = req.userApiKey?.id
      if (!apiKeyId) {
        throw new HttpError("Approvals belong to the user API key that asked for them", {
          status: 403,
          code: "USER_KEY_REQUIRED",
        })
      }
      const approval = await decisionService.getAgentApproval({
        workspaceId: req.workspaceId!,
        id: approvalId,
        apiKeyId,
      })
      res.json({
        data: {
          id: approval.id,
          operationId: approval.operationId,
          status: approval.status,
          expiresAt: approval.expiresAt?.toISOString() ?? null,
          note: approval.note,
          ...(approval.token === undefined ? {} : { token: approval.token }),
        },
      })
    },
  }
}
