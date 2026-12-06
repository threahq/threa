import type { ThreaApiClient } from "../api-client"
import { renderMemoDetail, renderMemoRecall, renderMemoResults } from "../commands/memos"
import { renderWhoami } from "../commands/identity"
import { getMemo, MEMO_LIMIT_MAX, recallMemos, searchMemos, whoami, type MemoSearchArgs } from "../ops"
import {
  arrayFlag,
  enumArrayFlag,
  instantFlag,
  intFlag,
  UsageError,
  type CommandSpec,
  type ParseOptions,
} from "../output"
import { KNOWLEDGE_TYPES, MEMO_TYPES } from "../tools/constants"
import type { MemoryConfig } from "./config"
import { connectCommand, type MemoryIo } from "./connect"

/** `connect` is the one no-config command, and gets only `io`. */
export interface MemoryContext {
  client: ThreaApiClient
  config: MemoryConfig
  io: MemoryIo
}

export type MemoryCommand = CommandSpec<MemoryContext>

const FILTER_OPTIONS: ParseOptions = {
  "knowledge-type": { type: "string", multiple: true },
  "memo-type": { type: "string", multiple: true },
  tag: { type: "string", multiple: true },
  before: { type: "string" },
  after: { type: "string" },
  limit: { type: "string" },
  exact: { type: "boolean" },
}

const FILTER_HELP =
  `  --knowledge-type t  ${KNOWLEDGE_TYPES.join("|")}; repeatable\n` +
  `  --memo-type t       ${MEMO_TYPES.join("|")} (the memo's source); repeatable\n` +
  "  --tag t             only memos carrying this tag; repeatable\n" +
  "  --before iso        only memos whose source messages were posted before this ISO-8601 datetime\n" +
  "  --after iso         only memos whose source messages were posted after this ISO-8601 datetime\n" +
  "  --limit n           max results, <= 100 (default 20)\n" +
  "  --exact             match the query as a literal phrase (same as wrapping it in double quotes)\n" +
  "  --json              force JSON output\n" +
  "  --help              show this help"

function memoFilters(values: Record<string, unknown>): MemoSearchArgs {
  return {
    memo_type: enumArrayFlag(values, "memo-type", MEMO_TYPES),
    knowledge_type: enumArrayFlag(values, "knowledge-type", KNOWLEDGE_TYPES),
    tags: arrayFlag(values, "tag"),
    before: instantFlag(values, "before"),
    after: instantFlag(values, "after"),
    limit: intFlag(values, "limit", MEMO_LIMIT_MAX),
    exact: values.exact === true ? true : undefined,
  }
}

const searchCommand: MemoryCommand = {
  name: "search",
  summary: "Search memos by meaning, or by exact phrase with --exact",
  usage: "memory search <query> [filters]",
  help:
    "memory search <query> [flags]\n\n" +
    "Search the team's memos: decisions, learnings, procedures and other knowledge captured from its " +
    "conversations. The query matches by meaning. Browse without a query with `memory list`.\n\n" +
    "Flags:\n" +
    FILTER_HELP,
  options: FILTER_OPTIONS,
  run: (ctx, positionals, values) => {
    const query = positionals.join(" ").trim()
    if (!query) throw new UsageError("memory search requires a <query>; browse without one with `memory list`")
    return searchMemos(ctx.client, { ...memoFilters(values), query })
  },
  render: (payload) => renderMemoResults(payload, "(no results)"),
}

const listCommand: MemoryCommand = {
  name: "list",
  summary: "List the most recent memos, newest first",
  usage: "memory list [filters]",
  help:
    "memory list [flags]\n\n" +
    "Browse the most recent memos, newest first (a search without a query). Takes the same filters as " +
    "`memory search`.\n\n" +
    "Flags:\n" +
    FILTER_HELP,
  options: FILTER_OPTIONS,
  run: (ctx, positionals, values) => {
    if (positionals.length > 0) throw new UsageError("memory list takes no query; use `memory search <query>`")
    return searchMemos(ctx.client, memoFilters(values))
  },
  render: (payload) => renderMemoResults(payload),
}

const getCommand: MemoryCommand = {
  name: "get",
  summary: "Get a memo by id, with the source messages it cites and their links",
  usage: "memory get <memoId>",
  help:
    "memory get <memoId>\n\n" +
    "Retrieve one memo with the source messages it was captured from, each with a link back to the " +
    "original message when the source has one. Find memo ids with `memory search` or `memory list`.\n\n" +
    "Flags:\n" +
    "  --json    force JSON output\n" +
    "  --help    show this help",
  options: {},
  run: (ctx, positionals) => {
    const id = positionals[0]
    if (!id) throw new UsageError("memory get requires a <memoId> (a memo_ id)")
    return getMemo(ctx.client, id)
  },
  render: renderMemoDetail,
}

const recallCommand: MemoryCommand = {
  name: "recall",
  summary: "Recall the few memos relevant to a question",
  usage: "memory recall <question>",
  help:
    "memory recall <question>\n\n" +
    "Pass the question or message you are about to answer; get back the few memos that help with it (at " +
    "most 5), scored for relevance by a model. Nothing comes back when memory holds nothing relevant. To " +
    "explore by idea or filter, use `memory search`.\n\n" +
    "Flags:\n" +
    "  --json    force JSON output\n" +
    "  --help    show this help",
  options: {},
  run: (ctx, positionals) => {
    const question = positionals.join(" ").trim()
    if (!question) throw new UsageError("memory recall requires a <question>")
    return recallMemos(ctx.client, question)
  },
  render: (payload) => renderMemoRecall(payload, "memory search"),
}

const whoamiCommand: MemoryCommand = {
  name: "whoami",
  summary: "Show who the key belongs to and where this client is bound",
  usage: "memory whoami",
  help:
    "memory whoami\n\n" +
    "Return the user the configured key belongs to, and the base URL and workspace this client is bound to. " +
    "Use it to confirm the key works.\n\n" +
    "Flags:\n" +
    "  --json    force JSON output\n" +
    "  --help    show this help",
  options: {},
  run: (ctx) => whoami(ctx.client, ctx.config),
  render: renderWhoami,
}

const mcpCommand: MemoryCommand = {
  name: "mcp",
  summary: "Serve search_memos, get_memo, recall_memos and whoami over MCP on stdio (`memory mcp serve`)",
  usage: "memory mcp serve",
  help:
    "memory mcp serve\n\n" +
    "Run the memory MCP server over stdio for an MCP client such as Claude Code. Register it with:\n" +
    "  claude mcp add memory --env MEMORY_BASE_URL=... --env MEMORY_API_KEY=... --env MEMORY_WORKSPACE_ID=... " +
    "-- memory mcp serve\n\n" +
    "Flags:\n" +
    "  --help    show this help",
  options: {},
  serve: true,
  run: (_ctx, positionals) => {
    const sub = positionals[0]
    if (sub !== "serve") {
      throw new UsageError(`unknown mcp subcommand "${sub ?? ""}"; the only subcommand is "serve"`)
    }
    return Promise.resolve(undefined)
  },
}

export const MEMORY_COMMANDS: MemoryCommand[] = [
  searchCommand,
  listCommand,
  getCommand,
  recallCommand,
  whoamiCommand,
  mcpCommand,
  connectCommand,
]
