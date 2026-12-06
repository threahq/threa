import { search, SEARCH_LIMIT_MAX, SEARCH_WHATS, type SearchArgs, type SearchWhat } from "../ops"
import {
  arrayFlag,
  fmtTimestamp,
  instantFlag,
  intFlag,
  snippet,
  streamLabel,
  stringFlag,
  UsageError,
  type CommandSpec,
} from "../output"
import { EXTRACTION_CONTENT_TYPES, KNOWLEDGE_TYPES, MEMO_SCOPES, MEMO_TYPES, STREAM_TYPES } from "../tools/constants"

export const searchCommand: CommandSpec = {
  name: "search",
  summary: "Search the workspace across messages, memos, or attachments",
  usage: "threa search [query] --what messages|memos|attachments [per-what filters]",
  help:
    "threa search [query] --what messages|memos|attachments [flags]\n\n" +
    "One search routed by --what. Only the filters valid for the chosen --what are accepted; passing another " +
    "is an error naming the offending flag. query is required for messages; for memos and attachments it is " +
    "optional (omit it to browse the most recent, newest first).\n\n" +
    "Common flags:\n" +
    "  --what w         messages | memos | attachments (required)\n" +
    "  --stream ref     limit to a source stream (stream_ id or #slug); repeatable\n" +
    "  --limit n        max results (messages/attachments <= 50, memos <= 100; default 20)\n" +
    "  --before iso     only results before this ISO-8601 datetime (messages and memos only; memos by when\n" +
    "                   their source messages were posted)\n" +
    "  --after iso      only results after this ISO-8601 datetime (messages and memos only; memos by when\n" +
    "                   their source messages were posted)\n" +
    "messages: --semantic  --exact  --type " +
    STREAM_TYPES.join("|") +
    " (repeatable)\n" +
    "memos:    --exact  --memo-type " +
    MEMO_TYPES.join("|") +
    " (repeatable)  --knowledge-type " +
    KNOWLEDGE_TYPES.join("|") +
    " (repeatable)  --tag t (repeatable)  --scope " +
    MEMO_SCOPES.join("|") +
    "\n" +
    "          --mine (only action items you owe; needs a personal key)\n" +
    "attachments: --content-type " +
    EXTRACTION_CONTENT_TYPES.join("|") +
    " (repeatable)\n" +
    "  --json           force JSON output\n" +
    "  --help           show this help",
  options: {
    what: { type: "string" },
    semantic: { type: "boolean" },
    exact: { type: "boolean" },
    stream: { type: "string", multiple: true },
    type: { type: "string", multiple: true },
    "memo-type": { type: "string", multiple: true },
    "knowledge-type": { type: "string", multiple: true },
    tag: { type: "string", multiple: true },
    scope: { type: "string" },
    mine: { type: "boolean" },
    "content-type": { type: "string", multiple: true },
    before: { type: "string" },
    after: { type: "string" },
    limit: { type: "string" },
  },
  run: (ctx, positionals, values) => {
    const what = stringFlag(values, "what")
    if (!what) throw new UsageError("search requires --what (messages, memos, or attachments)")
    if (!(SEARCH_WHATS as readonly string[]).includes(what)) {
      throw new UsageError(`--what must be one of ${SEARCH_WHATS.join(", ")}, got "${what}"`)
    }
    const args: SearchArgs = { what: what as SearchWhat }
    const query = positionals[0]
    if (query !== undefined) args.query = query
    if (values.semantic === true) args.semantic = true
    if (values.exact === true) args.exact = true
    const streams = arrayFlag(values, "stream")
    if (streams) args.stream_ids = streams
    const type = arrayFlag(values, "type")
    if (type) args.type = type as SearchArgs["type"]
    const memoType = arrayFlag(values, "memo-type")
    if (memoType) args.memo_type = memoType as SearchArgs["memo_type"]
    const knowledgeType = arrayFlag(values, "knowledge-type")
    if (knowledgeType) args.knowledge_type = knowledgeType as SearchArgs["knowledge_type"]
    const tags = arrayFlag(values, "tag")
    if (tags) args.tags = tags
    const scope = stringFlag(values, "scope")
    if (scope) args.scope = scope as SearchArgs["scope"]
    if (values.mine === true) args.mine = true
    const contentTypes = arrayFlag(values, "content-type")
    if (contentTypes) args.content_types = contentTypes as SearchArgs["content_types"]
    const before = instantFlag(values, "before")
    if (before) args.before = before
    const after = instantFlag(values, "after")
    if (after) args.after = after
    const limit = intFlag(values, "limit", SEARCH_LIMIT_MAX[args.what])
    if (limit !== undefined) args.limit = limit
    return search(ctx.client, ctx.resolver, args)
  },
  render: (payload) => {
    const p = payload as { data?: Array<Record<string, unknown>> }
    const rows = p.data ?? []
    if (rows.length === 0) return "(no results)"
    return rows.map(renderSearchResult).join("\n")
  },
}

export function joinFields(fields: Array<string | undefined>): string {
  return fields.filter(Boolean).join("  ")
}

export function renderSearchResult(r: Record<string, unknown>): string {
  if (r.memo && typeof r.memo === "object") return renderMemoResult(r)
  if (typeof r.filename === "string") return renderAttachmentResult(r)
  return renderMessageResult(r)
}

function renderMessageResult(r: Record<string, unknown>): string {
  const author = r.author as { name?: string; slug?: string } | undefined
  const who = author?.name ?? (typeof r.authorDisplayName === "string" ? r.authorDisplayName : undefined)
  const header = joinFields([
    String(r.id ?? "?"),
    fmtTimestamp(r.createdAt),
    streamLabel(r as Parameters<typeof streamLabel>[0]),
    who,
  ])
  return `${header}\n  ${snippet(r.content)}`
}

export function renderMemoResult(r: Record<string, unknown>): string {
  const memo = r.memo as Record<string, unknown>
  const source = (r.sourceStream ?? null) as { name?: string | null } | null
  const root = (r.rootStream ?? null) as { name?: string | null } | null
  const scope = [root?.name, source?.name].filter((n): n is string => Boolean(n))
  const scopeLabel = scope[0] === scope[1] ? scope[0] : scope.join(" › ")
  const owner = (r.owner ?? null) as { name?: string } | null
  const header = joinFields([
    String(memo.id ?? "?"),
    typeof memo.knowledgeType === "string" ? memo.knowledgeType : undefined,
    typeof memo.status === "string" && memo.status !== "active" ? memo.status : undefined,
    fmtTimestamp(memo.latestSourceAt),
    scopeLabel || undefined,
    typeof memo.ownerUserId === "string" ? `owner: ${owner?.name ?? memo.ownerUserId}` : undefined,
    typeof memo.dueAt === "string" ? `due: ${fmtTimestamp(memo.dueAt)}` : undefined,
  ])
  const title = typeof memo.title === "string" ? memo.title : ""
  return `${header}\n  ${snippet(`${title}${title && memo.abstract ? " — " : ""}${String(memo.abstract ?? "")}`)}`
}

function renderAttachmentResult(r: Record<string, unknown>): string {
  const header = joinFields([
    String(r.id ?? "?"),
    String(r.filename ?? "?"),
    typeof r.mimeType === "string" ? r.mimeType : undefined,
    fmtTimestamp(r.createdAt),
    streamLabel(r as Parameters<typeof streamLabel>[0]),
  ])
  const summary = snippet(r.summary)
  return summary ? `${header}\n  ${summary}` : header
}
