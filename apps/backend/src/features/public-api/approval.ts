import { createHash } from "crypto"
import type { Request } from "express"
import { THREA_APPROVAL_HEADER } from "@threahq/types"
import type { Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import { stableStringify } from "../../lib/stable-stringify"
import type { DecisionService } from "../decisions"
import type { OperationId } from "./routes"

export type ApprovalConsumer = (client: Querier) => Promise<void>

export interface ApprovalGate {
  requireApproval(
    req: Request,
    operationId: OperationId,
    action: string,
    bodyMarkdown?: string
  ): Promise<ApprovalConsumer | undefined>
}

const MARKDOWN_SPECIALS = /[\\`*_{}[\]()#+\-.!<>|~"]/g

export function markdownLiteral(value: string): string {
  return value.replace(/\s+/g, " ").replace(MARKDOWN_SPECIALS, "\\$&")
}

export function requestSha256(req: Request): string {
  const shape = { params: req.params ?? {}, query: req.query ?? {}, body: req.body ?? {} }
  return createHash("sha256").update(stableStringify(shape)).digest("hex")
}

function approvalInvalid(): HttpError {
  return new HttpError(
    "The approval token does not match this key, operation and request, or was already used or expired",
    { status: 403, code: "APPROVAL_INVALID" }
  )
}

export function createApprovalGate({ decisionService }: { decisionService: DecisionService }): ApprovalGate {
  return {
    async requireApproval(req, operationId, action, bodyMarkdown) {
      if (req.sessionPermissions) return undefined
      const key = req.userApiKey
      if (!key) {
        throw new HttpError("Only a user API key can ask a human to approve this operation", {
          status: 403,
          code: "USER_KEY_REQUIRED",
        })
      }

      const binding = {
        workspaceId: req.workspaceId!,
        apiKeyId: key.id,
        operationId,
        requestSha256: requestSha256(req),
      }
      const header = req.headers[THREA_APPROVAL_HEADER.toLowerCase()]
      const token = typeof header === "string" && header.length > 0 ? header : null
      if (!token) {
        const decision = await decisionService.requestAgentApproval({
          ...binding,
          userId: key.userId,
          title: `Your agent (key "${markdownLiteral(key.name)}") wants to ${action}`,
          bodyMarkdown: bodyMarkdown ?? null,
        })
        throw new HttpError("A human must approve this operation in Threa before it runs", {
          status: 403,
          code: "APPROVAL_REQUIRED",
          details: { approvalId: decision.id, expiresAt: decision.expiresAt?.toISOString() ?? null },
        })
      }

      const capability = { ...binding, token }
      if (!(await decisionService.isAgentApprovalUsable(capability))) throw approvalInvalid()
      return async (client) => {
        if (!(await decisionService.consumeAgentApproval(client, capability))) throw approvalInvalid()
      }
    },
  }
}
