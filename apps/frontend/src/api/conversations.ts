import { api } from "./client"
import { v1 } from "./v1"
import type {
  ConversationWithStaleness,
  ConversationStatus,
  BoardLens,
  BoardScopeStreamType,
  Message,
  BoardPost,
  BoardPostMessage,
  StreamConversation,
  StreamConversationMap,
} from "@threahq/types"
import type { ReadStateSnapshot } from "@/sync/read-state"

export interface ListConversationsParams {
  status?: ConversationStatus
  limit?: number
}

export interface SplitGroup {
  title: string
  summary?: string | null
  messageIds: string[]
}

export interface SplitProposal {
  conversationId: string
  groups: SplitGroup[]
  confidence: number
  reasoning: string | null
}

export interface SplitGroupInput {
  title: string
  summary?: string
  messageIds: string[]
}

export interface ListWorkspaceConversationsParams extends ListConversationsParams {
  lens?: BoardLens
  streams?: string[]
  types?: BoardScopeStreamType[]
  excludeStreams?: string[]
  excludeTypes?: BoardScopeStreamType[]
  labels?: string[]
  excludeLabels?: string[]
  showArchived?: boolean
  cursor?: string
}

export interface WorkspaceConversationsPage {
  posts: BoardPost[]
  nextCursor: string | null
}

export const conversationsApi = {
  async listByWorkspace(
    workspaceId: string,
    params?: ListWorkspaceConversationsParams
  ): Promise<WorkspaceConversationsPage> {
    const searchParams = new URLSearchParams()
    if (params?.status) searchParams.set("status", params.status)
    if (params?.lens && params.lens !== "all") searchParams.set("lens", params.lens)
    if (params?.streams && params.streams.length > 0) searchParams.set("streams", params.streams.join(","))
    if (params?.types && params.types.length > 0) searchParams.set("types", params.types.join(","))
    if (params?.excludeStreams && params.excludeStreams.length > 0)
      searchParams.set("excludeStreams", params.excludeStreams.join(","))
    if (params?.excludeTypes && params.excludeTypes.length > 0)
      searchParams.set("excludeTypes", params.excludeTypes.join(","))
    if (params?.labels && params.labels.length > 0) searchParams.set("labels", params.labels.join(","))
    if (params?.excludeLabels && params.excludeLabels.length > 0)
      searchParams.set("excludeLabels", params.excludeLabels.join(","))
    if (params?.showArchived) searchParams.set("archived", "true")
    if (params?.limit) searchParams.set("limit", params.limit.toString())
    if (params?.cursor) searchParams.set("cursor", params.cursor)
    const query = searchParams.toString()
    return api.get<WorkspaceConversationsPage>(
      `/api/workspaces/${workspaceId}/conversations${query ? `?${query}` : ""}`
    )
  },

  async listByStream(
    workspaceId: string,
    streamId: string,
    params?: ListConversationsParams
  ): Promise<StreamConversation[]> {
    const searchParams = new URLSearchParams()
    if (params?.status) searchParams.set("status", params.status)
    if (params?.limit) searchParams.set("limit", params.limit.toString())
    const query = searchParams.toString()
    const res = await api.get<{ conversations: StreamConversation[] }>(
      `/api/workspaces/${workspaceId}/streams/${streamId}/conversations${query ? `?${query}` : ""}`
    )
    return res.conversations
  },

  getStreamMap(workspaceId: string, streamId: string, timezone: string): Promise<StreamConversationMap> {
    return v1.get<StreamConversationMap>(
      workspaceId,
      `/streams/${streamId}/conversation-map?${new URLSearchParams({ tz: timezone })}`
    )
  },

  async getById(workspaceId: string, conversationId: string): Promise<ConversationWithStaleness> {
    const res = await api.get<{ conversation: ConversationWithStaleness }>(
      `/api/workspaces/${workspaceId}/conversations/${conversationId}`
    )
    return res.conversation
  },

  async getMessages(workspaceId: string, conversationId: string): Promise<Message[]> {
    const res = await api.get<{ messages: Message[] }>(
      `/api/workspaces/${workspaceId}/conversations/${conversationId}/messages`
    )
    return res.messages
  },

  async getBoardMessages(
    workspaceId: string,
    conversationId: string,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<BoardPostMessage[]> {
    const res = await api.get<{ messages: BoardPostMessage[] }>(
      `/api/workspaces/${workspaceId}/conversations/${conversationId}/board-messages`,
      options
    )
    return res.messages
  },

  async getBoardPost(workspaceId: string, conversationId: string): Promise<BoardPost> {
    const res = await api.get<{ post: BoardPost }>(
      `/api/workspaces/${workspaceId}/conversations/${conversationId}/board-post`
    )
    return res.post
  },

  async markRead(
    workspaceId: string,
    conversationId: string,
    throughMessageId: string
  ): Promise<{ streams: ReadStateSnapshot[] }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/read`, { throughMessageId })
  },

  async markUnread(
    workspaceId: string,
    conversationId: string,
    fromMessageId: string
  ): Promise<{ streams: ReadStateSnapshot[] }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/unread`, { fromMessageId })
  },

  async reassignMessage(
    workspaceId: string,
    conversationId: string,
    messageId: string
  ): Promise<{ conversation: ConversationWithStaleness; previousConversation: ConversationWithStaleness | null }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/messages/${messageId}/reassign`)
  },

  async settleMessage(
    workspaceId: string,
    conversationId: string,
    messageId: string
  ): Promise<{
    conversation: ConversationWithStaleness
    previousConversation: null
    settlingMessageIds: string[]
  }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/messages/${messageId}/settle`)
  },

  async reassignMessages(
    workspaceId: string,
    body: { streamId: string; messageIds: string[]; targetConversationId?: string | null }
  ): Promise<{ conversation: ConversationWithStaleness; sourceConversations: ConversationWithStaleness[] }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/reassign-messages`, body)
  },

  async proposeSplit(workspaceId: string, conversationId: string): Promise<SplitProposal> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/split-proposal`)
  },

  async applySplit(
    workspaceId: string,
    conversationId: string,
    groups: SplitGroupInput[]
  ): Promise<{ conversation: ConversationWithStaleness; newConversations: ConversationWithStaleness[] }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/split`, { groups })
  },

  async updateConversation(
    workspaceId: string,
    conversationId: string,
    body: { topicSummary?: string; status?: "active" | "resolved" }
  ): Promise<{ conversation: ConversationWithStaleness }> {
    return api.patch(`/api/workspaces/${workspaceId}/conversations/${conversationId}`, body)
  },

  async regenerateTitle(
    workspaceId: string,
    conversationId: string
  ): Promise<{ conversation: ConversationWithStaleness; deferred: false }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/regenerate-title`)
  },

  async hideConversation(workspaceId: string, conversationId: string): Promise<{ hiddenAt: string }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/hide`)
  },

  async unhideConversation(workspaceId: string, conversationId: string): Promise<{ ok: true }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/unhide`)
  },

  async muteStream(workspaceId: string, streamId: string): Promise<{ ok: true }> {
    return api.post(`/api/workspaces/${workspaceId}/streams/${streamId}/board-mute`)
  },

  async unmuteStream(workspaceId: string, streamId: string): Promise<{ ok: true }> {
    return api.post(`/api/workspaces/${workspaceId}/streams/${streamId}/board-unmute`)
  },

  async getBoardExclusions(
    workspaceId: string
  ): Promise<{ hiddenConversations: { conversationId: string; hiddenAt: string }[]; mutedStreamIds: string[] }> {
    return api.get(`/api/workspaces/${workspaceId}/board/exclusions`)
  },

  async splitThread(
    workspaceId: string,
    conversationId: string,
    threadStreamId: string
  ): Promise<{ conversation: ConversationWithStaleness; sourceConversation: ConversationWithStaleness }> {
    return api.post(`/api/workspaces/${workspaceId}/conversations/${conversationId}/split-thread`, { threadStreamId })
  },
}
