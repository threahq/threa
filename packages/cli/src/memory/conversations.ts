import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { ThreaApiClient } from "../api-client"
import { renderConversationRow } from "../commands/conversations"
import {
  listMemoryConversations,
  MEMORY_CONVERSATION_LIMIT_MAX,
  readMemoryConversation,
  type MemoryConversationListArgs,
} from "../ops"
import { fmtTimestamp, intFlag, renderList, snippet, stringFlag, UsageError } from "../output"
import { runTool } from "../tools/result"
import type { MemoryCommand } from "./commands"
import { namedStreams, type StreamRef } from "./messages"

interface Conversation {
  id: string
  status: string
  topicSummary: string | null
  summary: string | null
  messageCount: number
  lastActivityAt: string
  stream: StreamRef | null
  rootStream: StreamRef | null
}

interface ConversationMessage {
  content: string
  authorName: string | null
  createdAt: string
  permalink: string | null
}

interface ConversationDetail extends Conversation {
  messages: ConversationMessage[]
  hasMoreMessages: boolean
}

function renderConversation(conversation: Conversation): string {
  return renderConversationRow({ ...conversation, ...namedStreams(conversation) })
}

/** The conversation's line, then each message with its author, time and text, and its permalink where it has one. */
function renderConversationDetail(payload: unknown): string {
  const { data } = payload as { data: ConversationDetail }
  const messages = data.messages.map((message) =>
    [
      `  [${fmtTimestamp(message.createdAt)}] ${message.authorName ?? "?"}: ${snippet(message.content, 120)}`,
      ...(message.permalink ? [`    ${message.permalink}`] : []),
    ].join("\n")
  )
  const shown = data.hasMoreMessages ? ` (the first ${messages.length} of ${data.messageCount})` : ""
  return [renderConversation(data), `messages${shown}:`, ...messages].join("\n")
}

const LIST_FLAGS = ["stream", "cursor", "limit"] as const

export const conversationsCommand: MemoryCommand = {
  name: "conversations",
  summary: "List the conversations messages are grouped into, and read one with its messages",
  usage: "memory conversations list [--stream <id>] [--cursor c] [--limit n] | memory conversations read <id>",
  help:
    "memory conversations list [flags]\n" +
    "memory conversations read <id>\n\n" +
    "Memory groups the messages in every channel, DM and thread you can read into conversations. `list` shows " +
    "them newest activity first, each with its id, status, message count, last activity, channel and topic. " +
    "`read` shows one conversation with its messages oldest first, each with its author and a link that opens " +
    "it in its source when the source gave one. Hits from `memory messages` name the conversation they belong " +
    "to.\n\n" +
    "Flags (list):\n" +
    "  --stream id   only this channel and its threads; a thread id narrows to its channel\n" +
    "  --cursor c    the cursor a previous page printed\n" +
    `  --limit n     max conversations, <= ${MEMORY_CONVERSATION_LIMIT_MAX} (default 50)\n` +
    "  --json        force JSON output\n" +
    "  --help        show this help",
  options: { stream: { type: "string" }, cursor: { type: "string" }, limit: { type: "string" } },
  run: (ctx, positionals, values) => {
    const [verb, id, ...rest] = positionals
    if (verb === "list") {
      if (id !== undefined) throw new UsageError("memory conversations list takes no arguments")
      const args: MemoryConversationListArgs = {
        stream: stringFlag(values, "stream"),
        cursor: stringFlag(values, "cursor"),
        limit: intFlag(values, "limit", MEMORY_CONVERSATION_LIMIT_MAX),
      }
      return listMemoryConversations(ctx.client, args)
    }
    if (verb === "read") {
      if (!id || rest.length > 0) throw new UsageError("memory conversations read requires one <id> (a conv_ id)")
      const listFlag = LIST_FLAGS.find((flag) => values[flag] !== undefined)
      if (listFlag) throw new UsageError(`--${listFlag} applies to memory conversations list, not read`)
      return readMemoryConversation(ctx.client, id)
    }
    throw new UsageError(`unknown conversations subcommand "${verb ?? ""}"; use list or read`)
  },
  render: (payload) =>
    Array.isArray((payload as { data: unknown }).data)
      ? renderList(payload, renderConversation, { empty: "(no conversations)", cursorFlag: "cursor" })
      : renderConversationDetail(payload),
}

export function registerConversationTools(server: McpServer, client: ThreaApiClient): void {
  server.registerTool(
    "list_conversations",
    {
      title: "List conversations",
      description:
        "List the conversations memory grouped the team's messages into, in every channel, DM and thread the " +
        "key's user can read, newest activity first. `stream_id` keeps one channel and its threads (a thread id " +
        "narrows to its channel). The answer is { data, hasMore, cursor? }; each conversation carries id, " +
        "topicSummary, summary, status, participantIds, messageCount, lastActivityAt, stream { id, type, name } " +
        "and rootStream (the channel a thread hangs under, else null). Page by passing `cursor` back while " +
        `hasMore is true. limit ≤ ${MEMORY_CONVERSATION_LIMIT_MAX} (default 50). read_conversation opens one.`,
      inputSchema: {
        stream_id: z.string().min(1).optional(),
        cursor: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(MEMORY_CONVERSATION_LIMIT_MAX).optional(),
      },
    },
    async ({ stream_id, cursor, limit }) =>
      runTool(() => listMemoryConversations(client, { stream: stream_id, cursor, limit }))
  )

  server.registerTool(
    "read_conversation",
    {
      title: "Read a conversation",
      description:
        "Open one conversation with its messages, oldest first: the whole exchange around a search_messages " +
        "hit, whose cluster names the conversation id. The answer is { data } with the conversation's fields " +
        "as list_conversations returns them, plus messages (each with content, createdAt, authorName, streamId " +
        "and permalink, a link that opens it in its source, null when the source gave none) and " +
        "hasMoreMessages, true when only the first messages fit. A conversation you cannot read is a 404, the " +
        "same as one that does not exist.",
      inputSchema: { conversation_id: z.string().min(1) },
    },
    async ({ conversation_id }) => runTool(() => readMemoryConversation(client, conversation_id))
  )
}
