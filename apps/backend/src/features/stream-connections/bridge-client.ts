import {
  BRIDGE_WORKSPACE_HEADER,
  INTERNAL_API_KEY_HEADER,
  bridgeAttachmentResponseSchema,
  bridgeConversationIndexSchema,
  bridgeConversationsSchema,
  bridgeEventsSchema,
  bridgeManifestSchema,
  bridgeMemoIndexSchema,
  bridgeMemosSchema,
  bridgeProfilesSchema,
  bridgeSendMessageResponseSchema,
  type BridgeAddReaction,
  type BridgeAttachmentResponse,
  type BridgeConversationIndex,
  type BridgeConversations,
  type BridgeConversationsRequest,
  type BridgeEditMessage,
  type BridgeEvents,
  type BridgeManifest,
  type BridgeMemoIndex,
  type BridgeMemos,
  type BridgeMemosRequest,
  type BridgeProfiles,
  type BridgeProfilesRequest,
  type BridgeSendMessage,
  type BridgeSendMessageResponse,
} from "@threahq/types"
import { logger } from "../../lib/logger"
import { hostUnreachable, writeRefused } from "./errors"

const RETRYABLE_STATUSES = new Set([401, 408, 429])

const REQUEST_TIMEOUT_MS = 5_000

const isRetryable = (status: number): boolean => RETRYABLE_STATUSES.has(status) || status >= 500

type BridgeMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export interface ConnectionAddress {
  workspaceId: string
  connectionId: string
  callerWorkspaceId: string
}

export class BridgeClient {
  private readonly routerUrl: string
  private readonly apiKey: string

  constructor({ routerUrl, apiKey }: { routerUrl: string; apiKey: string }) {
    this.routerUrl = routerUrl.replace(/\/+$/, "")
    this.apiKey = apiKey
  }

  async poke(params: { partnerWorkspaceId: string; connectionId: string; hostWorkspaceId: string }): Promise<void> {
    await this.request(
      {
        workspaceId: params.partnerWorkspaceId,
        connectionId: params.connectionId,
        callerWorkspaceId: params.hostWorkspaceId,
      },
      "/poke",
      "POST"
    )
  }

  async getManifest(address: ConnectionAddress): Promise<BridgeManifest> {
    return bridgeManifestSchema.parse(await this.request(address, "/manifest", "GET"))
  }

  async listEvents(
    address: ConnectionAddress,
    params: { streamId: string; after: bigint; limit: number }
  ): Promise<BridgeEvents> {
    const query = new URLSearchParams({ after: params.after.toString(), limit: String(params.limit) })
    return bridgeEventsSchema.parse(
      await this.request(address, `/streams/${encodeURIComponent(params.streamId)}/events?${query}`, "GET")
    )
  }

  async getAttachment(address: ConnectionAddress, attachmentId: string): Promise<BridgeAttachmentResponse> {
    return bridgeAttachmentResponseSchema.parse(
      await this.request(address, `/attachments/${encodeURIComponent(attachmentId)}`, "GET")
    )
  }

  async getMemoIndex(address: ConnectionAddress): Promise<BridgeMemoIndex> {
    return bridgeMemoIndexSchema.parse(await this.request(address, "/memos", "GET"))
  }

  async getMemos(address: ConnectionAddress, memoIds: string[]): Promise<BridgeMemos> {
    return bridgeMemosSchema.parse(
      await this.request(address, "/memos", "POST", { memoIds } satisfies BridgeMemosRequest)
    )
  }

  async getConversationIndex(address: ConnectionAddress): Promise<BridgeConversationIndex> {
    return bridgeConversationIndexSchema.parse(await this.request(address, "/conversations", "GET"))
  }

  async getConversations(address: ConnectionAddress, conversationIds: string[]): Promise<BridgeConversations> {
    return bridgeConversationsSchema.parse(
      await this.request(address, "/conversations", "POST", {
        conversationIds,
      } satisfies BridgeConversationsRequest)
    )
  }

  async getProfiles(address: ConnectionAddress, userIds: string[]): Promise<BridgeProfiles> {
    return bridgeProfilesSchema.parse(
      await this.request(address, "/profiles", "POST", { userIds } satisfies BridgeProfilesRequest)
    )
  }

  async pokeProfiles(address: ConnectionAddress): Promise<void> {
    await this.request(address, "/profiles/poke", "POST")
  }

  async getAvatarFile(params: { workspaceId: string; userId: string; file: string }): Promise<Buffer | null> {
    const path = `/api/workspaces/${encodeURIComponent(params.workspaceId)}/users/${encodeURIComponent(params.userId)}/avatar/${encodeURIComponent(params.file)}`
    const res = await fetch(`${this.routerUrl}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`Avatar GET ${path} answered ${res.status}`)
    return Buffer.from(await res.arrayBuffer())
  }

  async sendMessage(
    address: ConnectionAddress,
    params: BridgeSendMessage & { streamId: string }
  ): Promise<BridgeSendMessageResponse> {
    const { streamId, ...body } = params
    return bridgeSendMessageResponseSchema.parse(await this.write(address, messagesPath(streamId), "POST", body))
  }

  async editMessage(
    address: ConnectionAddress,
    params: BridgeEditMessage & { streamId: string; messageId: string }
  ): Promise<void> {
    const { streamId, messageId, ...body } = params
    await this.write(address, messagePath(streamId, messageId), "PATCH", body)
  }

  async deleteMessage(
    address: ConnectionAddress,
    params: { streamId: string; messageId: string; authorId: string }
  ): Promise<void> {
    const query = new URLSearchParams({ authorId: params.authorId })
    await this.write(address, `${messagePath(params.streamId, params.messageId)}?${query}`, "DELETE")
  }

  async addReaction(
    address: ConnectionAddress,
    params: BridgeAddReaction & { streamId: string; messageId: string; emoji: string }
  ): Promise<void> {
    const { streamId, messageId, emoji, ...body } = params
    await this.write(address, reactionPath(streamId, messageId, emoji), "PUT", body)
  }

  async removeReaction(
    address: ConnectionAddress,
    params: { streamId: string; messageId: string; emoji: string; authorId: string }
  ): Promise<void> {
    const query = new URLSearchParams({ authorId: params.authorId })
    await this.write(address, `${reactionPath(params.streamId, params.messageId, params.emoji)}?${query}`, "DELETE")
  }

  private async request(
    address: ConnectionAddress,
    path: string,
    method: "GET" | "POST",
    body?: unknown
  ): Promise<unknown> {
    const { where, res, text } = await this.exchange(address, path, method, body)
    if (!res.ok) {
      const answer = `Bridge ${where} answered ${res.status}`
      throw isRetryable(res.status) ? hostUnreachable(answer) : new Error(answer)
    }
    return parseBody(text)
  }

  private async write(
    address: ConnectionAddress,
    path: string,
    method: BridgeMethod,
    body?: unknown
  ): Promise<unknown> {
    const { where, res, text } = await this.exchange(address, path, method, body)
    if (res.ok) return parseBody(text)
    let reason = ""
    try {
      const error = (parseBody(text) as { error?: unknown } | null)?.error
      if (typeof error === "string") reason = `: ${error}`
    } catch {}
    const answer = `Bridge ${where} answered ${res.status}${reason}`
    logger.warn({ ...address, where, status: res.status }, answer)
    throw isRetryable(res.status) ? hostUnreachable(answer) : writeRefused(answer)
  }

  private async exchange(
    address: ConnectionAddress,
    path: string,
    method: BridgeMethod,
    body?: unknown
  ): Promise<{ where: string; res: Response; text: string }> {
    const where = `${method} ${path.split("?")[0]}`
    try {
      const res = await this.send(address, path, method, body)
      return { where, res, text: await res.text() }
    } catch (error) {
      logger.warn({ ...address, where, err: error }, "Bridge call failed")
      throw hostUnreachable(`Bridge ${where} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private send(address: ConnectionAddress, path: string, method: BridgeMethod, body?: unknown): Promise<Response> {
    const url = `${this.routerUrl}/api/workspaces/${encodeURIComponent(address.workspaceId)}/stream-connections/${encodeURIComponent(address.connectionId)}/bridge${path}`
    return fetch(url, {
      method,
      headers: {
        [INTERNAL_API_KEY_HEADER]: this.apiKey,
        [BRIDGE_WORKSPACE_HEADER]: address.callerWorkspaceId,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  }
}

function messagesPath(streamId: string): string {
  return `/streams/${encodeURIComponent(streamId)}/messages`
}

function messagePath(streamId: string, messageId: string): string {
  return `${messagesPath(streamId)}/${encodeURIComponent(messageId)}`
}

function reactionPath(streamId: string, messageId: string, emoji: string): string {
  return `${messagePath(streamId, messageId)}/reactions/${encodeURIComponent(emoji)}`
}

function parseBody(text: string): unknown {
  return text ? JSON.parse(text) : null
}
