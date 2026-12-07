import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { ThreaApiClient } from "../api-client"
import { renderMemoResult, renderSearchResult } from "../commands/search"
import { MESSAGE_SEARCH_LIMIT_MAX, searchMessages } from "../ops"
import { arrayFlag, boolFlag, enumArrayFlag, instantFlag, intFlag, snippet, stringFlag, UsageError } from "../output"
import { STREAM_TYPES } from "../tools/constants"
import { instantArg } from "../tools/memos"
import { runTool } from "../tools/result"
import type { MemoryCommand } from "./commands"

export interface StreamRef {
  id: string
  type: string
  name: string | null
}

interface MessageHit extends Record<string, unknown> {
  id: string
  permalink: string | null
  authorName: string | null
  stream: StreamRef | null
  rootStream: StreamRef | null
}

interface MessageSearchAnswer {
  results: MessageHit[]
  clusters: Array<{
    conversation: { id: string; topicSummary: string | null; summary: string | null } | null
    hits: Array<{ id: string }>
  }>
  memos: Array<Record<string, unknown>>
  refine: { applied: boolean; note: string | null } | null
  semantic: string
}

function keywordOnlyNotice(semantic: string): string | undefined {
  if (semantic === "ai_budget_spent") {
    return "keyword only: the AI budget for today is spent, so nothing was matched by meaning"
  }
  if (semantic === "embedding_failed") {
    return "keyword only: the query could not be embedded, so nothing was matched by meaning"
  }
  return undefined
}

function refineNotice(refine: MessageSearchAnswer["refine"]): string | undefined {
  if (refine === null) return undefined
  if (!refine.applied) return `refine not applied, the list is unrefined${refine.note ? `: ${refine.note}` : ""}`
  return refine.note ? `refined: ${refine.note}` : undefined
}

/** The stream refs in the shape `streamLabel` reads; a thread has no name of its own, so its type names it under its channel. */
export function namedStreams(row: { stream: StreamRef | null; rootStream: StreamRef | null }) {
  const streamName = row.stream?.name ?? (row.rootStream ? row.stream?.type : undefined)
  return {
    stream: row.stream ? { id: row.stream.id, name: streamName } : undefined,
    rootStream: row.rootStream ? { id: row.rootStream.id, name: row.rootStream.name ?? undefined } : undefined,
  }
}

/** The hit in the shape `renderSearchResult` reads. */
function asSearchRow(hit: MessageHit): Record<string, unknown> {
  return {
    ...hit,
    author: hit.authorName === null ? undefined : { name: hit.authorName },
    ...namedStreams(hit),
  }
}

/** Each ranked hit once, with its conversation's id and topic and its permalink, then the memos in the answer. */
export function renderMessageSearch(payload: unknown): string {
  const answer = payload as MessageSearchAnswer
  const conversations = new Map(
    answer.clusters.flatMap(({ conversation, hits }) => {
      if (!conversation) return []
      const topic = snippet(conversation.topicSummary ?? conversation.summary ?? "")
      const line = `  conversation ${conversation.id}${topic ? `: ${topic}` : ""}`
      return hits.map((hit) => [hit.id, line] as const)
    })
  )
  const hits = answer.results.map((hit) => {
    const conversation = conversations.get(hit.id)
    return [
      renderSearchResult(asSearchRow(hit)),
      ...(conversation ? [conversation] : []),
      ...(hit.permalink ? [`  ${hit.permalink}`] : []),
    ].join("\n")
  })
  const memos = answer.memos.length > 0 ? ["memos:", ...answer.memos.map(renderMemoResult)] : []
  return [
    keywordOnlyNotice(answer.semantic),
    refineNotice(answer.refine),
    ...(hits.length > 0 ? hits : ["(no messages)"]),
    ...memos,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n")
}

export const messagesCommand: MemoryCommand = {
  name: "messages",
  summary: "Search the messages themselves, each with a link that opens it in its source",
  usage: "memory messages <query> [flags]",
  help:
    "memory messages <query> [flags]\n\n" +
    "Search the messages in every channel, DM and thread you can read, by their words and by meaning. Each hit " +
    "shows who wrote it, where, when and its text, the conversation it belongs to (open it with " +
    "`memory conversations read <id>`), then a link that opens it in its source when the source gave " +
    "one. Messages are the raw record; for the decisions and other knowledge captured from them, use " +
    "`memory search`. The first line says when the answer is keyword only, and why.\n\n" +
    "Flags:\n" +
    "  --exact             match the query as a literal substring\n" +
    "  --phrase text       a literal phrase every hit must contain; repeatable\n" +
    "  --deep              also search rewordings of the query (more model calls)\n" +
    '  --refine text       narrow the answer with an instruction, such as "only the final decision"; repeatable\n' +
    "  --from id           only messages written by this user id\n" +
    `  --type t            ${STREAM_TYPES.join("|")}; repeatable\n` +
    "  --before iso        only messages posted before this ISO-8601 datetime\n" +
    "  --after iso         only messages posted at or after this ISO-8601 datetime\n" +
    `  --limit n           max results, <= ${MESSAGE_SEARCH_LIMIT_MAX} (default 20)\n` +
    "  --json              force JSON output\n" +
    "  --help              show this help",
  options: {
    exact: { type: "boolean" },
    phrase: { type: "string", multiple: true },
    deep: { type: "boolean" },
    refine: { type: "string", multiple: true },
    from: { type: "string" },
    type: { type: "string", multiple: true },
    before: { type: "string" },
    after: { type: "string" },
    limit: { type: "string" },
  },
  run: (ctx, positionals, values) => {
    const query = positionals.join(" ").trim()
    if (!query) throw new UsageError("memory messages requires a <query>")
    return searchMessages(ctx.client, {
      query,
      phrases: arrayFlag(values, "phrase"),
      from: stringFlag(values, "from"),
      type: enumArrayFlag(values, "type", STREAM_TYPES),
      before: instantFlag(values, "before"),
      after: instantFlag(values, "after"),
      exact: boolFlag(values, "exact") || undefined,
      limit: intFlag(values, "limit", MESSAGE_SEARCH_LIMIT_MAX),
      deep: boolFlag(values, "deep") || undefined,
      refine: arrayFlag(values, "refine"),
    })
  },
  render: renderMessageSearch,
}

export function registerSearchMessagesTool(server: McpServer, client: ThreaApiClient): void {
  server.registerTool(
    "search_messages",
    {
      title: "Search messages",
      description:
        "Search the team's messages in every channel, DM and thread the key's user can read, by their words and " +
        "by meaning. Messages are the raw record of what was said; memos (search_memos) are the knowledge " +
        "extracted from them. Use search_memos for what the team decided or knows, and this tool to find, quote " +
        "or point someone to the message itself. `exact: true` matches the query as a literal substring; " +
        "phrases are literal phrases every hit must contain. Filters: from (an author's user id), type (stream " +
        "types), before/after (ISO-8601 datetimes), limit (≤100, default 20). `deep: true` also searches " +
        "rewordings of the query (more model calls); refine narrows the answer with plain-language instructions, " +
        "oldest first (one model call). The answer is { results, clusters, memos, refine, semantic }. results " +
        "are the ranked hits, each with content, createdAt, authorName, stream { id, type, name }, rootStream " +
        "(the channel a thread reply hangs under, else null) and permalink, a link that opens the message in its " +
        "source (null when the source gave none): give it to the person so they can open the message. clusters " +
        "group the same hits by conversation, with its id and topicSummary; read_conversation with that id opens " +
        "the whole conversation around a hit. memos are memos near the query (get_memo " +
        "for their sources). semantic 'ai_budget_spent' or 'embedding_failed' means the answer is keyword only; " +
        "refine.applied false means the refinement failed and the list is unrefined.",
      inputSchema: {
        query: z.string().min(1),
        phrases: z.array(z.string().min(1)).optional(),
        exact: z.boolean().optional(),
        deep: z.boolean().optional(),
        refine: z.array(z.string().min(1)).optional(),
        from: z.string().optional(),
        type: z.array(z.enum(STREAM_TYPES)).optional(),
        before: z.string().optional(),
        after: z.string().optional(),
        limit: z.number().int().min(1).max(MESSAGE_SEARCH_LIMIT_MAX).optional(),
      },
    },
    async (args) =>
      runTool(() =>
        searchMessages(client, {
          ...args,
          before: instantArg("before", args.before),
          after: instantArg("after", args.after),
        })
      )
  )
}
