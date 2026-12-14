import { createHash } from "crypto"
import type { Request } from "express"
import {
  THREA_APPROVAL_HEADER,
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_ROLE_SLUGS,
  WorkspaceIntegrationProviders,
  rolesGrant,
  type AgentApprovalSubject,
  type WorkspaceIntegrationProvider,
} from "@threahq/types"
import type { Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import { stableStringify } from "../../lib/stable-stringify"
import type { DecisionService } from "../decisions"
import type { WorkspaceService } from "../workspaces"
import type { OperationId } from "./routes"

export type ApprovalConsumer = (client: Querier) => Promise<void>

export interface ApprovalGate {
  requireApproval(
    req: Request,
    operationId: OperationId,
    subject: () => Promise<AgentApprovalSubject>
  ): Promise<ApprovalConsumer | undefined>
}

const MARKDOWN_SPECIALS = /[\\`*_{}[\]()#+\-.!<>|~"]/g

function markdownLiteral(value: string): string {
  return value.replace(/\s+/g, " ").replace(MARKDOWN_SPECIALS, "\\$&")
}

function quoted(value: string): string {
  return `"${markdownLiteral(value)}"`
}

const PROVIDER_NAMES: Record<WorkspaceIntegrationProvider, string> = {
  [WorkspaceIntegrationProviders.GITHUB]: "GitHub",
  [WorkspaceIntegrationProviders.LINEAR]: "Linear",
}

function describeEmails(emails: string[]): string {
  const [first, ...rest] = emails.map(markdownLiteral)
  if (rest.length === 0) return first
  return `${first} and ${rest.length} ${rest.length === 1 ? "other" : "others"}`
}

function describeAction(subject: AgentApprovalSubject, workspaceName: string): string {
  const workspace = quoted(workspaceName)
  switch (subject.kind) {
    case "removeMember":
      return `remove ${markdownLiteral(subject.member.name)} from ${workspace}`
    case "inviteMembers":
      return `invite ${describeEmails(subject.emails)} as ${subject.role} to ${workspace}`
    case "changeMemberRole": {
      const name = markdownLiteral(subject.member.name)
      if (rolesGrant([subject.toRole], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)) {
        return `make ${name} ${subject.toRole === WORKSPACE_ROLE_SLUGS.OWNER ? "an owner" : "an admin"} of ${workspace}`
      }
      return `change ${name} from ${subject.fromRole} to ${subject.toRole} in ${workspace}`
    }
    case "archiveBot":
      return `archive the bot ${quoted(subject.bot.name)}, revoking its keys and channel access`
    case "grantKeyAdminScopes": {
      const added = subject.addedScopes.join(", ")
      if (subject.key.id === null) return `create an API key ${quoted(subject.key.name)} with admin scopes ${added}`
      return `give the API key ${quoted(subject.key.name)} admin scopes ${added}`
    }
    case "disconnectIntegration": {
      const account = subject.accountName ? ` for ${quoted(subject.accountName)}` : ""
      return `disconnect the ${PROVIDER_NAMES[subject.provider]} integration${account}`
    }
    default: {
      const unknown: never = subject
      throw new Error(`Unknown approval subject ${JSON.stringify(unknown)}`)
    }
  }
}

export function describeApproval(keyName: string, subject: AgentApprovalSubject, workspaceName: string): string {
  return `Your agent (key ${quoted(keyName)}) wants to ${describeAction(subject, workspaceName)}`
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

export function createApprovalGate({
  decisionService,
  workspaceService,
}: {
  decisionService: DecisionService
  workspaceService: Pick<WorkspaceService, "getWorkspaceById">
}): ApprovalGate {
  return {
    async requireApproval(req, operationId, buildSubject) {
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
          buildCard: async () => {
            const [subject, workspace] = await Promise.all([
              buildSubject(),
              workspaceService.getWorkspaceById(binding.workspaceId),
            ])
            return {
              title: describeApproval(key.name, subject, workspace?.name ?? binding.workspaceId),
              approval: { requesterKeyName: key.name, subject },
            }
          },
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
