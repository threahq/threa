import type { ThreaApiClient } from "../api-client"
import { renderMemoDetail, renderMemoRecall, renderMemoResults } from "../commands/memos"
import { renderWhoami } from "../commands/identity"
import { createSkillCommand } from "../commands/skill"
import { getMemo, MEMO_LIMIT_MAX, recallMemos, searchMemos, whoami, type MemoSearchArgs } from "../ops"
import {
  arrayFlag,
  boolFlag,
  enumArrayFlag,
  instantFlag,
  intFlag,
  renderList,
  UsageError,
  type CommandSpec,
  type ParseOptions,
} from "../output"
import { KNOWLEDGE_TYPES, MEMO_TYPES } from "../tools/constants"
import { UnresolvedRefError } from "../tools/result"
import type { MemoryConfig } from "./config"
import { connectCommand, type MemoryIo } from "./connect"
import { conversationsCommand } from "./conversations"
import { messagesCommand } from "./messages"

/** The no-config commands (`connect`, `skill`) get only `io`. */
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
  mine: { type: "boolean" },
}

const FILTER_HELP =
  `  --knowledge-type t  ${KNOWLEDGE_TYPES.join("|")}; repeatable\n` +
  "  --mine              only action items you owe\n" +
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
    mine: boolFlag(values, "mine") || undefined,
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
  summary:
    "Serve search_memos, search_messages, get_memo, recall_memos, list_conversations, read_conversation and " +
    "whoami over MCP on stdio (`memory mcp serve`)",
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

interface Channel {
  id: string
  kind: "channel" | "dm" | "group_dm"
  name: string | null
  external: boolean
  memoryMode: "auto" | "off"
  memberNames: string[]
}

function renderChannel(channel: Channel): string {
  // A dm with nobody else in it is the caller's own.
  const label = channel.kind === "channel" ? `#${channel.name ?? ""}` : channel.memberNames.join(", ") || "(you)"
  const state = channel.memoryMode === "off" ? "off" : "on"
  return [channel.id, state, channel.kind, label, ...(channel.external ? ["external"] : [])].join("  ")
}

async function switchChannel(ctx: MemoryContext, ref: string, memoryMode: Channel["memoryMode"]): Promise<unknown> {
  const { data } = await ctx.client.get<{ data: Channel[] }>("/channels")
  const name = ref.startsWith("#") ? ref.slice(1) : ref
  const byId = data.filter((channel) => channel.id === ref)
  const matches = byId.length > 0 ? byId : data.filter((channel) => channel.name === name)
  if (matches.length > 1) {
    throw new UsageError(`"${ref}" names ${matches.length} channels; pass one of their ids`, {
      hint: matches.map(renderChannel).join("\n"),
    })
  }
  const [channel] = matches
  if (!channel) throw new UnresolvedRefError(`no channel you can see is named or has the id "${ref}"`)
  return ctx.client.patch(`/channels/${encodeURIComponent(channel.id)}`, { memoryMode })
}

const channelsCommand: MemoryCommand = {
  name: "channels",
  summary: "List the channels and DMs memory can read, and switch memory on or off for one",
  usage: "memory channels [--off|--on] | memory channels on|off <ref>",
  help:
    "memory channels [--off|--on]\n" +
    "memory channels on <ref>\n" +
    "memory channels off <ref>\n\n" +
    "List every channel, DM and group DM you have access to, with its memory state, kind, name (members for a " +
    "DM) and whether it is shared with another organization. Off pauses memory for a channel: new messages are " +
    "not read or extracted while it is off, and what memory already captured stays. Turning it on again reads " +
    "what was posted meanwhile. Switching applies for everyone in the workspace. <ref> is a channel id or its " +
    "exact name, with or without a leading #.\n\n" +
    "Flags:\n" +
    "  --off     list only channels memory is off for\n" +
    "  --on      list only channels memory is on for\n" +
    "  --json    force JSON output\n" +
    "  --help    show this help",
  options: { off: { type: "boolean" }, on: { type: "boolean" } },
  run: async (ctx, positionals, values) => {
    const [verb, ref, ...rest] = positionals
    const onOnly = boolFlag(values, "on")
    const offOnly = boolFlag(values, "off")
    if (verb === "on" || verb === "off") {
      if (!ref || rest.length > 0) throw new UsageError(`memory channels ${verb} requires one <ref>`)
      if (onOnly || offOnly) throw new UsageError("--on and --off filter the list; they do not switch")
      return switchChannel(ctx, ref, verb === "on" ? "auto" : "off")
    }
    if (verb !== undefined) throw new UsageError(`unknown channels subcommand "${verb}"; use on, off, or none`)
    if (onOnly && offOnly) throw new UsageError("pass --on or --off, not both")
    const { data } = await ctx.client.get<{ data: Channel[] }>("/channels")
    if (!onOnly && !offOnly) return { data }
    return { data: data.filter((channel) => (channel.memoryMode === "off") === offOnly) }
  },
  render: (payload) => {
    const { data } = payload as { data: Channel | Channel[] }
    return Array.isArray(data) ? renderList(payload, renderChannel, { empty: "(no channels)" }) : renderChannel(data)
  },
}

export const MEMORY_COMMANDS: MemoryCommand[] = [
  searchCommand,
  listCommand,
  getCommand,
  recallCommand,
  messagesCommand,
  conversationsCommand,
  whoamiCommand,
  channelsCommand,
  createSkillCommand<MemoryContext>("memory-cli", "memory"),
  mcpCommand,
  connectCommand,
]
