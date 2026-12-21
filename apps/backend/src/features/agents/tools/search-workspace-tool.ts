import { z } from "zod"
import {
  AgentStepTypes,
  AgentToolNames,
  TOOL_CATEGORIES_BY_NAME,
  STREAM_TYPES,
  StreamTypes,
  type StreamType,
} from "@threahq/types"
import { logger } from "../../../lib/logger"
import { isMessageId, type ArchiveStatus } from "@threahq/record"
import { listDmDisplayNames, searchDmStreamsByParticipant, StreamRepository, type Stream } from "../../streams"
import { SearchRepository } from "../../search"
import { PeoplePurposes, UserRepository } from "../../workspaces"
import { MessageRepository, MessageWindows, type Message } from "../../messaging"
import { ConversationRepository, type Conversation } from "@threahq/memory"
import { resolveActorNames } from "../actor-names"
import { enrichMessageSearchResults } from "../researcher"
import { resolveStreamIdentifier } from "./identifier-resolver"
import { defineAgentTool, type AgentToolResult } from "../runtime"
import { workspaceMessageUrl, workspaceStreamUrl } from "../workspace-links"
import type { WorkspaceToolDeps } from "./tool-deps"
import { truncateCodePoints } from "../../../lib/truncate"

const SearchMessagesSchema = z.object({
  query: z.string().describe("The search query to find relevant messages in the workspace"),
  stream: z
    .string()
    .optional()
    .describe(
      "Optional: limit search to a specific stream. Can be an ID (stream_xxx), a slug (general), or a prefixed slug (#general)"
    ),
  exact: z
    .boolean()
    .optional()
    .default(false)
    .describe("If true, search for exact phrase matches instead of semantic similarity"),
})

export interface MessageSearchResult {
  id: string
  content: string
  authorName: string
  authorId: string
  authorType: string
  streamId: string
  streamName: string
  createdAt: string
}

const SearchStreamsSchema = z.object({
  query: z
    .string()
    .optional()
    .describe("Find streams by name, or a DM by its participant's name. Omit to list recent streams"),
  types: z.array(z.enum(STREAM_TYPES)).optional().describe("Filter by stream types"),
  archived: z
    .enum(["include", "only", "exclude"])
    .optional()
    .describe(
      '"include" (default) returns archived streams alongside active ones, "only" returns just archived streams, "exclude" leaves them out'
    ),
})

export type SearchStreamsInput = z.infer<typeof SearchStreamsSchema>

const ARCHIVE_STATUS_BY_FILTER: Record<NonNullable<SearchStreamsInput["archived"]>, ArchiveStatus[]> = {
  include: ["active", "archived"],
  only: ["archived"],
  exclude: ["active"],
}

export interface StreamSearchResult {
  id: string
  type: string
  name: string | null
  description: string | null
  archived: boolean
}

interface RankedStreamSearchResult {
  result: StreamSearchResult
  score: number
  sourceOrder: number
}

const SearchUsersSchema = z.object({
  query: z.string().describe("The search query to find users by slug, name, or email"),
})

export interface UserSearchResult {
  id: string
  name: string
  email: string | null
}

const GetStreamMessagesSchema = z.object({
  stream: z
    .string()
    .describe(
      "The stream to get messages from. Can be an ID (stream_xxx), a slug (general), or a prefixed slug (#general)"
    ),
  limit: z
    .number()
    .optional()
    .default(10)
    .describe("Maximum number of recent messages to retrieve (default: 10, max: 20)"),
})

export interface StreamMessagesResult {
  id: string
  content: string
  authorId: string
  authorName: string
  authorType: string
  createdAt: string
}

const MAX_RESULTS = 10
const MAX_STREAM_MESSAGES = 20

const SEARCH_MESSAGES_DESCRIPTION = `Search for messages in the workspace knowledge base. Use this to find:
- Previous discussions about a topic
- Specific information mentioned in past conversations
- Context about decisions or plans

Set exact=true to find literal phrase matches (useful for error messages, IDs, or quoted text).
Optionally filter by stream using ID (stream_xxx), slug (general), or prefixed slug (#general).
Semantic searches are rewritten into alternative phrasings and reranked, so describe what you remember in plain words rather than guessing exact wording.`

const SEARCH_MESSAGES_PROMPT_BLOCK = `## Searching Messages

You have a \`search_messages\` tool. It rewrites a plain-language query into alternative phrasings, searches keyword and meaning together, and reranks the results, so it works best when the query describes what the user is looking for rather than guessing the words they used.

- Write the query as a description of the thing: who was involved, what it was about, what happened. Do not compress it into keywords.
- The user often remembers a direction, not details. Search with their description as given, then, if results are thin, search again from a different angle: what the conversation would have been about, what someone would have written at the time, or a related topic they mentioned.
- Do at least two differently phrased searches before concluding something is not there. When you still come up empty, say what you searched for so the user can correct the direction.
- Results also carry \`conversations\`: whole discussions whose topic matches the query, each with a message count, a time span and the id of its first message. Use one when the user is after a discussion rather than a line in it; \`firstMessageId\` is the message to cite or link to open the thread at its start.
- Set \`exact=true\` only for literal strings (error messages, ids, quoted text). Use \`stream\` only when the user names a channel or the conversation makes it obvious.
- For broad recall ("what did we decide about…", "have I talked about…") prefer \`workspace_research\`, which searches messages, memos and attachments together and follows up on its own.`

export function createSearchMessagesTool(deps: WorkspaceToolDeps) {
  const { db, workspaceId, accessibleStreamIds, searchService } = deps

  return defineAgentTool({
    name: "search_messages",
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.SEARCH_MESSAGES],
    promptBlock: SEARCH_MESSAGES_PROMPT_BLOCK,
    description: SEARCH_MESSAGES_DESCRIPTION,
    inputSchema: SearchMessagesSchema,

    execute: async (input): Promise<AgentToolResult> => {
      try {
        let filterStreamIds = accessibleStreamIds
        if (input.stream) {
          const resolved = await resolveStreamIdentifier(db, workspaceId, input.stream, accessibleStreamIds)
          if (!resolved.resolved)
            return {
              output: JSON.stringify({
                query: input.query,
                stream: input.stream,
                exact: input.exact,
                results: [],
                message: "No matching messages found",
              }),
            }
          filterStreamIds = await SearchRepository.expandStreamIdsWithThreads(db, workspaceId, [resolved.id])
        }

        const { results: searchResults, conversations: conversationHits } = await searchService.search({
          workspaceId,
          permissions: { accessibleStreamIds },
          query: input.query,
          filters: input.stream ? { streamIds: filterStreamIds } : undefined,
          limit: 10,
          exact: input.exact,
          deep: !input.exact,
        })

        const [enriched, conversationStreams] = await Promise.all([
          enrichMessageSearchResults(db, workspaceId, searchResults),
          StreamRepository.findByIds(db, workspaceId, [...new Set(conversationHits.map((c) => c.streamId))]),
        ])
        const results: MessageSearchResult[] = enriched.map((r) => ({
          id: r.id,
          content: r.content,
          authorName: r.authorName,
          authorId: r.authorId,
          authorType: r.authorType,
          streamId: r.streamId,
          streamName: r.streamName,
          createdAt: r.createdAt.toISOString(),
        }))
        const streamNameById = new Map(
          conversationStreams.map((stream) => [stream.id, stream.displayName ?? stream.slug ?? stream.type])
        )
        const conversations = conversationHits.map((c) => ({
          id: c.id,
          topic: c.topicSummary,
          summary: c.summary ? truncateCodePoints(c.summary, 297, "...") : null,
          stream: streamNameById.get(c.streamId) ?? "Unknown",
          streamId: c.streamId,
          messageCount: c.messageCount,
          firstMessageId: c.firstMessageId,
          from: c.firstMessageAt?.toISOString() ?? null,
          to: c.lastMessageAt?.toISOString() ?? null,
        }))

        if (results.length === 0 && conversations.length === 0) {
          return {
            output: JSON.stringify({
              query: input.query,
              stream: input.stream,
              exact: input.exact,
              results: [],
              conversations: [],
              message: "No matching messages found",
            }),
          }
        }

        logger.debug(
          { query: input.query, stream: input.stream, exact: input.exact, resultCount: results.length },
          "Message search completed"
        )

        return {
          provenanceStreamIds: [...results.map((r) => r.streamId), ...conversations.map((c) => c.streamId)],
          output: JSON.stringify({
            query: input.query,
            stream: input.stream,
            exact: input.exact,
            results: results.slice(0, MAX_RESULTS).map((r) => ({
              id: r.id,
              content: truncateCodePoints(r.content, 297, "..."),
              author: r.authorName,
              authorId: r.authorId,
              authorType: r.authorType,
              streamId: r.streamId,
              stream: r.streamName,
              url: workspaceMessageUrl(workspaceId, r.streamId, r.id),
              date: r.createdAt,
            })),
            conversations: conversations.map((c) => ({
              ...c,
              url: c.firstMessageId
                ? workspaceMessageUrl(workspaceId, c.streamId, c.firstMessageId)
                : workspaceStreamUrl(workspaceId, c.streamId),
            })),
          }),
        }
      } catch (error) {
        logger.error({ error, query: input.query }, "Message search failed")
        return {
          output: JSON.stringify({
            error: `Search failed: ${error instanceof Error ? error.message : "Unknown error"}`,
            query: input.query,
          }),
        }
      }
    },

    trace: {
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      hidden: true,
      formatContent: (input) =>
        JSON.stringify({
          tool: "search_messages",
          query: input.query ?? "",
          stream: input.stream ?? null,
        }),
    },
  })
}

const BROWSE_STREAM_TYPES: StreamType[] = [StreamTypes.CHANNEL, StreamTypes.SCRATCHPAD, StreamTypes.DM]

function toStreamSearchResult(
  stream: Stream,
  { dmName, archived }: { dmName: string | undefined; archived: boolean }
): StreamSearchResult {
  return {
    id: stream.id,
    type: stream.type,
    name:
      stream.type === StreamTypes.DM
        ? (dmName ?? stream.displayName ?? "(direct message)")
        : (stream.displayName ?? stream.slug ?? null),
    description: stream.description ?? null,
    archived,
  }
}

async function listRecentStreams(
  deps: WorkspaceToolDeps,
  params: { types: StreamType[] | undefined; archiveStatus: ArchiveStatus[] }
): Promise<StreamSearchResult[]> {
  const { db, workspaceId, accessibleStreamIds, invokingUserId } = deps
  const streams = await StreamRepository.listRecentlyActive(db, {
    workspaceId,
    streamIds: accessibleStreamIds,
    types: params.types?.length ? params.types : BROWSE_STREAM_TYPES,
    archiveStatus: params.archiveStatus,
    limit: MAX_RESULTS,
  })

  const [dmNames, archivedIds] = await Promise.all([
    listDmDisplayNames({
      db,
      workspaceId,
      invokingUserId,
      streamIds: streams.filter((stream) => stream.type === StreamTypes.DM).map((stream) => stream.id),
    }),
    StreamRepository.filterEffectivelyArchivedIds(
      db,
      workspaceId,
      streams.map((stream) => stream.id)
    ),
  ])
  const archived = new Set(archivedIds)

  return streams.map((stream) =>
    toStreamSearchResult(stream, { dmName: dmNames.get(stream.id), archived: archived.has(stream.id) })
  )
}

async function findStreamsByName(
  deps: WorkspaceToolDeps,
  params: { query: string; types: StreamType[] | undefined; archiveStatus: ArchiveStatus[] }
): Promise<StreamSearchResult[]> {
  const { db, workspaceId, accessibleStreamIds, invokingUserId } = deps
  const { query, types, archiveStatus } = params

  const [nameMatches, dmSearchResults] = await Promise.all([
    StreamRepository.searchByName(db, {
      workspaceId,
      streamIds: accessibleStreamIds,
      query,
      types,
      archiveStatus,
      limit: MAX_RESULTS,
    }),
    searchDmStreamsByParticipant({
      db,
      workspaceId,
      invokingUserId,
      accessibleStreamIds,
      query,
      types,
      archiveStatus,
      limit: MAX_RESULTS,
    }),
  ])

  const archived = new Set(
    await StreamRepository.filterEffectivelyArchivedIds(db, workspaceId, [
      ...nameMatches.map((stream) => stream.id),
      ...dmSearchResults.map((result) => result.streamId),
    ])
  )
  const dmDisplayNamesById = new Map(dmSearchResults.map((result) => [result.streamId, result.displayName]))

  const rankedResults: RankedStreamSearchResult[] = [
    ...nameMatches.map((stream, index): RankedStreamSearchResult => {
      const searchText =
        stream.type === StreamTypes.DM
          ? (dmDisplayNamesById.get(stream.id) ?? stream.displayName ?? stream.slug ?? "")
          : (stream.displayName ?? stream.slug ?? "")

      return {
        result: toStreamSearchResult(stream, {
          dmName: dmDisplayNamesById.get(stream.id),
          archived: archived.has(stream.id),
        }),
        score: scoreStreamSearchResultName(searchText, query),
        sourceOrder: index,
      }
    }),
    ...dmSearchResults.map(
      (result, index): RankedStreamSearchResult => ({
        result: {
          id: result.streamId,
          type: StreamTypes.DM,
          name: result.displayName,
          description: null,
          archived: archived.has(result.streamId),
        },
        score: result.score,
        sourceOrder: nameMatches.length + index,
      })
    ),
  ]

  const bestResultById = new Map<string, RankedStreamSearchResult>()
  for (const entry of rankedResults) {
    const existing = bestResultById.get(entry.result.id)
    if (
      !existing ||
      entry.score < existing.score ||
      (entry.score === existing.score && entry.sourceOrder < existing.sourceOrder)
    ) {
      bestResultById.set(entry.result.id, entry)
    }
  }

  return [...bestResultById.values()]
    .sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score
      if (a.result.archived !== b.result.archived) return a.result.archived ? 1 : -1
      if (a.sourceOrder !== b.sourceOrder) return a.sourceOrder - b.sourceOrder
      return (a.result.name ?? "").localeCompare(b.result.name ?? "")
    })
    .map((entry) => entry.result)
    .slice(0, MAX_RESULTS)
}

export function createSearchStreamsTool(deps: WorkspaceToolDeps) {
  const { workspaceId } = deps

  return defineAgentTool({
    name: "search_streams",
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.SEARCH_STREAMS],
    description: `Search for streams (channels, scratchpads, DMs) in the workspace. Use this to find:
- Specific channels or conversations
- Where certain topics are discussed
- Related discussions in other streams

Without a query it lists the most recently active channels, scratchpads and DMs. Threads are listed only if types includes "thread". Archived streams are included and marked archived: true.`,
    inputSchema: SearchStreamsSchema,

    execute: async (input): Promise<AgentToolResult> => {
      try {
        const query = input.query?.trim() ?? ""
        const archiveStatus = ARCHIVE_STATUS_BY_FILTER[input.archived ?? "include"]
        const results = query
          ? await findStreamsByName(deps, { query, types: input.types, archiveStatus })
          : await listRecentStreams(deps, { types: input.types, archiveStatus })

        if (results.length === 0) {
          return {
            output: JSON.stringify({
              query: input.query,
              types: input.types,
              results: [],
              message: "No matching streams found",
            }),
          }
        }

        logger.debug({ query: input.query, types: input.types, resultCount: results.length }, "Stream search completed")

        return {
          provenanceStreamIds: results.map((r) => r.id),
          output: JSON.stringify({
            query: input.query,
            types: input.types,
            results: results.slice(0, MAX_RESULTS).map((r) => ({
              id: r.id,
              type: r.type,
              name: r.name ?? "(unnamed)",
              description: r.description ? truncateCodePoints(r.description, 97, "...") : null,
              ...(r.archived && { archived: true }),
              url: workspaceStreamUrl(workspaceId, r.id),
            })),
          }),
        }
      } catch (error) {
        logger.error({ error, query: input.query }, "Stream search failed")
        return {
          output: JSON.stringify({
            error: `Search failed: ${error instanceof Error ? error.message : "Unknown error"}`,
            query: input.query,
          }),
        }
      }
    },

    trace: {
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      hidden: true,
      formatContent: (input) => JSON.stringify({ tool: "search_streams", query: input.query ?? "" }),
    },
  })
}

export function createSearchUsersTool(deps: WorkspaceToolDeps) {
  const { db, workspaceId, peopleViewer } = deps

  return defineAgentTool({
    name: "search_users",
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.SEARCH_USERS],
    description: `Search for users in the workspace by name or email. Use this to find:
- A specific person
- Who to ask about a topic
- Contact information`,
    inputSchema: SearchUsersSchema,

    execute: async (input): Promise<AgentToolResult> => {
      try {
        const members = await UserRepository.searchByNameOrSlug(db, workspaceId, input.query, 10, {
          viewer: peopleViewer,
          purpose: PeoplePurposes.TARGETABLE,
        })
        const results: UserSearchResult[] = members.map((m) => ({ id: m.id, name: m.name, email: m.email }))

        if (results.length === 0) {
          return {
            output: JSON.stringify({
              query: input.query,
              results: [],
              message: "No matching users found",
            }),
          }
        }

        logger.debug({ query: input.query, resultCount: results.length }, "User search completed")

        return {
          output: JSON.stringify({
            query: input.query,
            results: results.slice(0, MAX_RESULTS).map((r) => ({
              id: r.id,
              name: r.name,
              email: r.email,
            })),
          }),
        }
      } catch (error) {
        logger.error({ error, query: input.query }, "User search failed")
        return {
          output: JSON.stringify({
            error: `Search failed: ${error instanceof Error ? error.message : "Unknown error"}`,
            query: input.query,
          }),
        }
      }
    },

    trace: {
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      hidden: true,
      formatContent: (input) => JSON.stringify({ tool: "search_users", query: input.query ?? "" }),
    },
  })
}

async function extendToConversationStart(
  db: WorkspaceToolDeps["db"],
  workspaceId: string,
  latest: Message[]
): Promise<{ messages: Message[]; conversationByMessageId: Map<string, Conversation>; opening?: Conversation }> {
  const conversationByMessageId = await ConversationRepository.findPrimariesByMessageIds(
    db,
    workspaceId,
    latest.map((m) => m.id)
  )
  const first = latest[0]
  const opening = first ? conversationByMessageId.get(first.id) : undefined
  if (!first || !opening) return { messages: latest, conversationByMessageId }

  const shown = new Set(latest.map((m) => m.id))
  const earlier = await MessageRepository.listLatestByIdsBefore(
    db,
    workspaceId,
    first.streamId,
    opening.messageIds.filter((id) => !shown.has(id)),
    first.sequence,
    MAX_STREAM_MESSAGES - latest.length
  )
  for (const m of earlier) conversationByMessageId.set(m.id, opening)
  return { messages: [...earlier, ...latest], conversationByMessageId, opening }
}

export function createGetStreamMessagesTool(deps: WorkspaceToolDeps) {
  const { db, workspaceId, accessibleStreamIds } = deps

  return defineAgentTool({
    name: "get_stream_messages",
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.GET_STREAM_MESSAGES],
    description: `Get recent messages from a specific stream (channel, scratchpad, DM, or thread). Use this to:
- See what's being discussed in another stream
- Get context from a related conversation
- Check recent activity in a channel

When the most recent messages start partway through a conversation, earlier messages of that conversation are included so you see how it began. For a thread, \`threadOpening\` is the message the thread hangs off. Each message carries its \`conversationId\`, and \`conversations\` gives each one's topic and summary.

You can reference streams by their ID (stream_xxx), slug (general), or prefixed slug (#general).`,
    inputSchema: GetStreamMessagesSchema,

    execute: async (input): Promise<AgentToolResult> => {
      try {
        const limit = Math.min(input.limit ?? 10, MAX_STREAM_MESSAGES)

        const resolved = await resolveStreamIdentifier(db, workspaceId, input.stream, accessibleStreamIds)
        if (!resolved.resolved) {
          return {
            output: JSON.stringify({
              stream: input.stream,
              messages: [],
              message: "No messages found in this stream (it may be empty or you may not have access)",
            }),
          }
        }

        const [stream] = await StreamRepository.findByIds(db, workspaceId, [resolved.id])
        if (!stream) {
          return {
            output: JSON.stringify({
              stream: input.stream,
              messages: [],
              message: "No messages found in this stream (it may be empty or you may not have access)",
            }),
          }
        }
        const streamName = stream.displayName ?? stream.slug ?? stream.type
        const window = await MessageWindows.latest(db, stream, limit)
        const { messages, conversationByMessageId, opening } = await extendToConversationStart(
          db,
          workspaceId,
          window.messages
        )
        const threadOpening = window.opening

        const names = await resolveActorNames(
          db,
          workspaceId,
          [...(threadOpening ? [threadOpening] : []), ...messages].map((m) => m.authorId)
        )

        const results: StreamMessagesResult[] = messages.map((m) => ({
          id: m.id,
          content: m.contentMarkdown,
          authorId: m.authorId,
          authorName: names.get(m.authorId) ?? "Unknown",
          authorType: m.authorType,
          createdAt: m.createdAt.toISOString(),
        }))

        if (results.length === 0 && !threadOpening) {
          return {
            output: JSON.stringify({
              stream: input.stream,
              messages: [],
              message: "No messages found in this stream (it may be empty or you may not have access)",
            }),
          }
        }

        logger.debug({ stream: input.stream, messageCount: results.length }, "Stream messages retrieved")

        const conversations = new Map(
          messages.flatMap((m) => {
            const conversation = conversationByMessageId.get(m.id)
            return conversation ? [[conversation.id, conversation] as const] : []
          })
        )
        const earlierNotShown = opening
          ? opening.messageIds.length -
            messages.filter((m) => conversationByMessageId.get(m.id)?.id === opening.id).length
          : 0
        return {
          provenanceStreamIds: [resolved.id],
          output: JSON.stringify({
            stream: input.stream,
            streamId: resolved.id,
            streamName,
            url: workspaceStreamUrl(workspaceId, resolved.id),
            ...(threadOpening && {
              threadOpening: {
                id: threadOpening.id,
                content: truncateCodePoints(threadOpening.contentMarkdown, 497, "..."),
                author: names.get(threadOpening.authorId) ?? "Unknown",
                date: threadOpening.createdAt.toISOString(),
                url: isMessageId(threadOpening.id)
                  ? workspaceMessageUrl(workspaceId, threadOpening.streamId, threadOpening.id)
                  : workspaceStreamUrl(workspaceId, threadOpening.streamId),
              },
            }),
            ...(earlierNotShown > 0 && {
              note: `${earlierNotShown} earlier messages of the conversation the first message belongs to are not shown.${opening?.summary ? " Its summary covers them." : ""}`,
            }),
            conversations: [...conversations.values()].map((c) => ({
              id: c.id,
              topic: c.topicSummary,
              summary: c.summary ? truncateCodePoints(c.summary, 297, "...") : null,
              messageCount: c.messageIds.length,
            })),
            messages: results.map((r) => ({
              id: r.id,
              content: truncateCodePoints(r.content, 497, "..."),
              author: r.authorName,
              authorId: r.authorId,
              authorType: r.authorType,
              date: r.createdAt,
              conversationId: conversationByMessageId.get(r.id)?.id ?? null,
              url: workspaceMessageUrl(workspaceId, resolved.id, r.id),
            })),
          }),
        }
      } catch (error) {
        logger.error({ error, stream: input.stream }, "Get stream messages failed")
        return {
          output: JSON.stringify({
            error: `Failed to get messages: ${error instanceof Error ? error.message : "Unknown error"}`,
            stream: input.stream,
          }),
        }
      }
    },

    trace: {
      stepType: AgentStepTypes.WORKSPACE_SEARCH,
      hidden: true,
      formatContent: (input) => JSON.stringify({ tool: "get_stream_messages", stream: input.stream ?? null }),
    },
  })
}

function scoreStreamSearchResultName(name: string, query: string): number {
  const normalizedName = name.trim().toLowerCase()
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return Number.POSITIVE_INFINITY
  if (normalizedName === normalizedQuery) return 0
  if (normalizedName.startsWith(normalizedQuery)) return 1
  if (normalizedName.includes(normalizedQuery)) return 2
  return 3
}
