import type { Pool, PoolClient } from "pg"
import type { z } from "zod"
import { AuthorTypes, type AuthorType } from "@threahq/types"
import { HttpError } from "@threahq/backend-common"
import type { JSONContent } from "@threahq/prosemirror"
import { withTransaction } from "../../db"
import { MessageRepository, type EventService } from "../messaging"
import type { StreamService, StreamWritePrincipal } from "../streams"
import { assertStreamWritable, StreamRepository } from "../streams"
import { E2eStreamsRepository } from "../e2e-streams"
import { BotRepository } from "./bot-repository"
import type { DelegatedTask, DelegationService } from "../delegations"
import type { completeDelegationSchema } from "./schemas"

interface Dependencies {
  pool: Pool
  delegationService: DelegationService
  eventService: EventService
  streamService: StreamService
}

export interface DelegationResultAuthor {
  authorId: string
  authorType: AuthorType
  sentVia?: string
}

export interface CompleteDelegationParams {
  workspaceId: string
  id: string
  claimToken: string
  delegation: DelegatedTask
  principal: StreamWritePrincipal
  author: DelegationResultAuthor | null
  contentMarkdown: string | null
  contentJson: JSONContent | null
  attachmentIds: string[]
  useLegacyResultAnchor: boolean
  anchorMarkdown: string | null
  anchorJson: JSONContent | null
  metadata: z.infer<typeof completeDelegationSchema>["metadata"]
}

export type DelegationCompletionService = ReturnType<typeof createDelegationCompletionService>

export function createDelegationCompletionService({
  pool,
  delegationService,
  eventService,
  streamService,
}: Dependencies) {
  return {
    async findResultThreadId(delegation: DelegatedTask): Promise<string | undefined> {
      if (!delegation.resultMessageId) return undefined
      const resultMessage = await MessageRepository.findById(pool, delegation.workspaceId, delegation.resultMessageId)
      if (resultMessage && resultMessage.streamId !== delegation.streamId) return resultMessage.streamId
      return (
        await StreamRepository.findByAnchor(
          pool,
          delegation.workspaceId,
          delegation.streamId,
          delegation.resultMessageId
        )
      )?.id
    },

    async assertPlaintextWritable(workspaceId: string, streamId: string): Promise<void> {
      if (await E2eStreamsRepository.isE2eStream(pool, workspaceId, streamId)) {
        throw new HttpError("Stream is end-to-end encrypted; the public API cannot post plaintext to it", {
          status: 400,
          code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
        })
      }
    },

    async findLiveBot(workspaceId: string, botId: string) {
      const bot = await BotRepository.findById(pool, workspaceId, botId)
      if (!bot || bot.archivedAt) {
        throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      }
      return bot
    },

    complete(params: CompleteDelegationParams) {
      const {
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
      } = params
      return withTransaction(pool, async (client: PoolClient) => {
        if (contentMarkdown) {
          await assertStreamWritable(client, {
            workspaceId,
            streamId: delegation.streamId,
            principal,
          })
        }
        const claim = await delegationService.findClaimedForUpdate(client, { workspaceId, id, claimToken })
        if (!claim) {
          throw new HttpError("Delegation claim not found", { status: 404, code: "NOT_FOUND" })
        }
        let resultMessageId: string | undefined
        let resultThreadId: string | undefined
        let threadStreamId: string | undefined
        if (contentMarkdown && contentJson && author) {
          let threadAnchorId: string
          if (useLegacyResultAnchor && anchorMarkdown && anchorJson) {
            const { message: anchor } = await eventService.createMessageForPrincipalInTransaction(client, principal, {
              workspaceId,
              streamId: delegation.streamId,
              authorId: author.authorId,
              authorType: author.authorType,
              contentJson: anchorJson,
              contentMarkdown: anchorMarkdown,
              clientMessageId: `delegation:${delegation.id}`,
              sentVia: author.sentVia,
            })
            threadAnchorId = anchor.id
            resultMessageId = anchor.id
          } else {
            const createdEventId = await delegationService.findCreatedEventId(client, { workspaceId, id })
            if (!createdEventId) {
              throw new HttpError("Delegation card event not found", {
                status: 500,
                code: "DELEGATION_EVENT_MISSING",
              })
            }
            threadAnchorId = createdEventId
          }

          const thread = await streamService.createThreadForPrincipalOn(client, principal, {
            workspaceId,
            parentStreamId: delegation.streamId,
            parentAnchorId: threadAnchorId,
            createdBy: author.authorId,
            createdByType: author.authorType === AuthorTypes.BOT ? "bot" : "user",
          })
          const { message: result } = await eventService.createMessageForPrincipalInTransaction(client, principal, {
            workspaceId,
            streamId: thread.id,
            authorId: author.authorId,
            authorType: author.authorType,
            contentJson,
            contentMarkdown,
            attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
            clientMessageId: `delegation:${delegation.id}:result`,
            sentVia: author.sentVia,
            metadata,
          })
          resultThreadId = thread.id
          if (!useLegacyResultAnchor) {
            resultMessageId = result.id
            threadStreamId = thread.id
          }
        }
        const completed = await delegationService.completeInTransaction(client, {
          workspaceId,
          id,
          claimToken,
          resultMessageId,
          threadStreamId,
        })
        if (!completed) {
          throw new HttpError("Delegation claim not found", { status: 404, code: "NOT_FOUND" })
        }
        return { completed, resultMessageId, resultThreadId }
      })
    },
  }
}
