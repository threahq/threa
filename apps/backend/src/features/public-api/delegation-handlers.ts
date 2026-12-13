import type { Request, Response } from "express"
import type { Pool } from "pg"
import { AuthorTypes, DelegationStatuses, THREA_CALLBACK_TOKEN_HEADER, sentViaApiKey } from "@threahq/types"
import { HttpError, validateRequest } from "@threahq/backend-common"
import { collectAttachmentReferenceIds, parseMarkdown } from "@threahq/prosemirror"
import { normalizeMessage, toEmoji } from "../emoji"
import type { StreamService, StreamWritePrincipal } from "../streams"
import { listAccessibleStreamIds } from "../streams"
import type { BotChannelService } from "../api-keys"
import { hashCallbackToken } from "../agents"
import type { DelegatedTask, DelegationService } from "../delegations"
import type { DelegationCompletionService, DelegationResultAuthor } from "./delegation-completion-service"
import type { BotAccessRequestService } from "../bot-access-requests"
import {
  claimDelegationSchema,
  completeDelegationSchema,
  failDelegationSchema,
  listDelegationsQuerySchema,
  reportDelegationStatusSchema,
  requestDelegationAccessSchema,
} from "./schemas"
import { actingUser } from "./principal"

interface DelegationPublicApiDeps {
  pool: Pool
  delegationService: DelegationService
  delegationCompletionService: DelegationCompletionService
  streamService: StreamService
  botChannelService: BotChannelService
  botAccessRequestService: BotAccessRequestService
}

function serializeDelegation(delegation: DelegatedTask) {
  return {
    id: delegation.id,
    streamId: delegation.streamId,
    title: delegation.title,
    status: delegation.status,
    claimedByLabel: delegation.claimedByLabel ?? undefined,
    statusNote: delegation.statusNote ?? undefined,
    resultMessageId: delegation.resultMessageId ?? undefined,
    sourceConversationId: delegation.sourceConversationId ?? undefined,
    createdAt: delegation.createdAt.toISOString(),
    statusChangedAt: delegation.statusChangedAt.toISOString(),
  }
}

export function createDelegationPublicApiHandlers({
  pool,
  delegationService,
  delegationCompletionService,
  streamService,
  botChannelService,
  botAccessRequestService,
}: DelegationPublicApiDeps) {
  type KeyIdentity =
    | { kind: "user"; userId: string; userName: string; apiKeyId: string | null }
    | { kind: "bot"; botId: string }

  function resolveKeyIdentity(req: Request): KeyIdentity {
    const user = actingUser(req)
    if (user) {
      return { kind: "user", userId: user.id, userName: user.name, apiKeyId: req.userApiKey?.id ?? null }
    }
    if (req.botApiKey) {
      return { kind: "bot", botId: req.botApiKey.botId }
    }
    throw new HttpError("No API key context", { status: 401, code: "UNAUTHORIZED" })
  }

  async function streamAccessibleFor(identity: KeyIdentity, workspaceId: string, streamId: string): Promise<boolean> {
    if (identity.kind === "user") {
      return (await streamService.tryAccess(streamId, workspaceId, identity.userId)) !== null
    }
    return botChannelService.isStreamActionableForBot(workspaceId, identity.botId, streamId)
  }

  async function resolveAccessibleDelegation(
    identity: KeyIdentity,
    workspaceId: string,
    id: string
  ): Promise<DelegatedTask> {
    const delegation = await delegationService.getById({ workspaceId, id })
    if (!delegation || !(await streamAccessibleFor(identity, workspaceId, delegation.streamId))) {
      throw new HttpError("Delegation not found", { status: 404, code: "NOT_FOUND" })
    }
    return delegation
  }

  function requireCallbackToken(req: Request): string {
    const token = req.header(THREA_CALLBACK_TOKEN_HEADER)
    if (!token) {
      throw new HttpError(`Missing ${THREA_CALLBACK_TOKEN_HEADER} header`, { status: 401, code: "UNAUTHORIZED" })
    }
    return token
  }

  return {
    async listDelegations(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const workspaceId = req.workspaceId!
      const { since } = validateRequest(listDelegationsQuerySchema, req.query)

      const open = await delegationService.listOpen({ workspaceId, since: since ? new Date(since) : undefined })
      const accessible =
        identity.kind === "user"
          ? await listAccessibleStreamIds(
              pool,
              workspaceId,
              identity.userId,
              open.map((d) => d.streamId)
            )
          : new Set(await botChannelService.getActionableStreamIdsForBot(workspaceId, identity.botId))
      res.json({ data: open.filter((d) => accessible.has(d.streamId)).map(serializeDelegation) })
    },

    async getDelegation(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const delegation = await resolveAccessibleDelegation(identity, req.workspaceId!, req.params.delegationId!)
      res.json({
        data: {
          ...serializeDelegation(delegation),
          brief: delegation.brief,
          contextRefs: delegation.contextRefs,
          claimExpiresAt: delegation.claimExpiresAt?.toISOString(),
        },
      })
    },

    async claimDelegation(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const workspaceId = req.workspaceId!
      const id = req.params.delegationId!
      const { claimedByLabel, idempotencyKey } = validateRequest(claimDelegationSchema, req.body)

      await resolveAccessibleDelegation(identity, workspaceId, id)

      const result = await delegationService.claim({ workspaceId, id, claimedByLabel, idempotencyKey })
      if (!result.ok) {
        if (result.reason === "not_found") {
          throw new HttpError("Delegation not found", { status: 404, code: "NOT_FOUND" })
        }
        throw new HttpError("Delegation is not open to claim", { status: 409, code: "DELEGATION_NOT_OPEN" })
      }

      res.json({
        data: {
          ...serializeDelegation(result.delegation),
          brief: result.delegation.brief,
          contextRefs: result.delegation.contextRefs,
          claimToken: result.claimToken,
          claimExpiresAt: result.delegation.claimExpiresAt!.toISOString(),
        },
      })
    },

    async releaseDelegation(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const claimToken = requireCallbackToken(req)
      await resolveAccessibleDelegation(identity, req.workspaceId!, req.params.delegationId!)
      const reopened = await delegationService.release({
        workspaceId: req.workspaceId!,
        id: req.params.delegationId!,
        claimToken,
      })
      if (!reopened) throw new HttpError("Delegation claim not found", { status: 404, code: "NOT_FOUND" })
      res.json({ data: serializeDelegation(reopened) })
    },

    async heartbeatDelegation(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const claimToken = requireCallbackToken(req)
      await resolveAccessibleDelegation(identity, req.workspaceId!, req.params.delegationId!)

      const claimExpiresAt = await delegationService.heartbeat({
        workspaceId: req.workspaceId!,
        id: req.params.delegationId!,
        claimToken,
      })
      if (!claimExpiresAt) {
        throw new HttpError("Delegation claim not found", { status: 404, code: "NOT_FOUND" })
      }
      res.json({ data: { claimExpiresAt: claimExpiresAt.toISOString() } })
    },

    async reportDelegationStatus(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const claimToken = requireCallbackToken(req)
      const { statusNote } = validateRequest(reportDelegationStatusSchema, req.body)
      await resolveAccessibleDelegation(identity, req.workspaceId!, req.params.delegationId!)

      const running = await delegationService.markRunning({
        workspaceId: req.workspaceId!,
        id: req.params.delegationId!,
        claimToken,
        statusNote,
      })
      if (!running) {
        throw new HttpError("Delegation claim not found", { status: 404, code: "NOT_FOUND" })
      }
      res.json({ data: serializeDelegation(running) })
    },

    async completeDelegation(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const workspaceId = req.workspaceId!
      const id = req.params.delegationId!
      const claimToken = requireCallbackToken(req)
      const { resultMarkdown, metadata } = validateRequest(completeDelegationSchema, req.body)

      const delegation = await resolveAccessibleDelegation(identity, workspaceId, id)

      if (
        delegation.status === DelegationStatuses.COMPLETED &&
        delegation.claimTokenHash === hashCallbackToken(claimToken)
      ) {
        res.json({
          data: {
            ...serializeDelegation(delegation),
            resultMessageId: delegation.resultMessageId ?? undefined,
            resultThreadId: await delegationCompletionService.findResultThreadId(delegation),
          },
        })
        return
      }

      const principal: StreamWritePrincipal =
        identity.kind === "user" ? { kind: "user", userId: identity.userId } : { kind: "bot", botId: identity.botId }
      let author: DelegationResultAuthor | null = null
      if (resultMarkdown) {
        await delegationCompletionService.assertPlaintextWritable(workspaceId, delegation.streamId)
        if (identity.kind === "user") {
          author = {
            authorId: identity.userId,
            authorType: AuthorTypes.USER,
            sentVia: identity.apiKeyId ? sentViaApiKey(identity.apiKeyId) : undefined,
          }
        } else {
          const bot = await delegationCompletionService.findLiveBot(workspaceId, identity.botId)
          author = { authorId: bot.id, authorType: AuthorTypes.BOT }
        }
      }
      const contentMarkdown = resultMarkdown ? normalizeMessage(resultMarkdown) : null
      const contentJson = contentMarkdown ? parseMarkdown(contentMarkdown, undefined, toEmoji) : null
      const attachmentIds = contentJson ? collectAttachmentReferenceIds(contentJson) : []
      const useLegacyResultAnchor = req.apiVersion === "2026-07-12"
      const anchorMarkdown =
        useLegacyResultAnchor && contentMarkdown
          ? normalizeMessage(`✓ Completed: **${delegation.title}**. Result in thread.`)
          : null
      const anchorJson = anchorMarkdown ? parseMarkdown(anchorMarkdown, undefined, toEmoji) : null

      const { completed, resultMessageId, resultThreadId } = await delegationCompletionService.complete({
        workspaceId,
        id,
        claimToken,
        delegation,
        principal,
        author,
        contentMarkdown,
        contentJson,
        attachmentIds,
        useLegacyResultAnchor,
        anchorMarkdown,
        anchorJson,
        metadata,
      })

      res.json({ data: { ...serializeDelegation(completed), resultMessageId, resultThreadId } })
    },

    async failDelegation(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      const claimToken = requireCallbackToken(req)
      const { errorMessage } = validateRequest(failDelegationSchema, req.body)
      await resolveAccessibleDelegation(identity, req.workspaceId!, req.params.delegationId!)

      const failed = await delegationService.fail({
        workspaceId: req.workspaceId!,
        id: req.params.delegationId!,
        claimToken,
        statusNote: errorMessage,
      })
      if (!failed) {
        const existing = await delegationService.getById({
          workspaceId: req.workspaceId!,
          id: req.params.delegationId!,
        })
        if (
          existing?.status === DelegationStatuses.FAILED &&
          existing.claimTokenHash === hashCallbackToken(claimToken)
        ) {
          res.json({ data: serializeDelegation(existing) })
          return
        }
        throw new HttpError("Delegation claim not found", { status: 404, code: "NOT_FOUND" })
      }
      res.json({ data: serializeDelegation(failed) })
    },

    async requestDelegationAccess(req: Request, res: Response) {
      const identity = resolveKeyIdentity(req)
      if (identity.kind === "user") {
        throw new HttpError("A user key's access follows the user; ask the user to join the stream", {
          status: 400,
          code: "USER_KEY_CANNOT_REQUEST_ACCESS",
        })
      }
      const workspaceId = req.workspaceId!
      const id = req.params.delegationId!
      const { requestedByLabel } = validateRequest(requestDelegationAccessSchema, req.body)

      const delegation = await delegationService.getById({ workspaceId, id })
      if (!delegation) {
        throw new HttpError("Delegation not found", { status: 404, code: "NOT_FOUND" })
      }
      if (await botChannelService.isStreamActionableForBot(workspaceId, identity.botId, delegation.streamId)) {
        res.json({ data: { status: "already_granted" } })
        return
      }

      const bot = await delegationCompletionService.findLiveBot(workspaceId, identity.botId)

      const { request } = await botAccessRequestService.request({
        workspaceId,
        streamId: delegation.streamId,
        botId: identity.botId,
        botName: bot.name,
        delegationId: delegation.id,
        delegationTitle: delegation.title,
        requestedByLabel,
      })
      res.json({ data: { requestId: request.id, status: request.status } })
    },
  }
}
