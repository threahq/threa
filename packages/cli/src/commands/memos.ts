import { enrichMemoOwners } from "../enrich"
import { getMemo, MEMO_LIMIT_MAX, recallMemos, search } from "../ops"
import {
  arrayFlag,
  boolFlag,
  fmtTimestamp,
  intFlag,
  snippet,
  UsageError,
  type NounSpec,
  type VerbSpec,
} from "../output"
import type { Envelope } from "../tools/result"
import { joinFields, renderMemoResult } from "./search"

export function renderMemoResults(payload: unknown, empty = "(no memos)"): string {
  const rows = (payload as { data?: Array<Record<string, unknown>> }).data ?? []
  return rows.map(renderMemoResult).join("\n") || empty
}

/** `searchCommand` names the command to fall back to when recall could not judge. */
export function renderMemoRecall(payload: unknown, searchCommand: string): string {
  const { data = [], outcome } = payload as { data?: Array<Record<string, unknown>>; outcome?: string }
  if (data.length > 0) return data.map((memo) => renderMemoResult({ memo, owner: memo.owner })).join("\n")
  if (outcome === "nothing_relevant" || outcome === "no_candidates") return "(nothing relevant)"
  return `(recall ${outcome ?? "failed"}; try \`${searchCommand}\`)`
}

interface SourceMessage {
  id?: string
  streamName?: string
  authorName?: string
  content?: string
  createdAt?: string
  permalink?: string | null
}

/** The memo as one search row, then each source message it came from, with its link back when the source gave one. */
export function renderMemoDetail(payload: unknown): string {
  const detail = (payload as { data: Record<string, unknown> }).data
  const sources = ((detail.sourceMessages ?? []) as SourceMessage[]).map((source) => {
    const header = joinFields([source.id ?? "?", fmtTimestamp(source.createdAt), source.streamName, source.authorName])
    return [`  ${header}`, `    ${snippet(source.content)}`, ...(source.permalink ? [`    ${source.permalink}`] : [])]
  })
  const successor = typeof detail.successorMemoId === "string" ? [`  successor: ${detail.successorMemoId}`] : []
  return [renderMemoResult(detail), ...successor, ...sources.flat()].join("\n")
}

const listVerb: VerbSpec = {
  name: "list",
  summary: "List the most recent memos, optionally scoped to streams",
  usage: "threa memos list [--stream ref]... [--mine] [--limit n]",
  help:
    "threa memos list [flags]\n\n" +
    "Browse preserved workspace memos, newest first (a query-less memo search). Filter further with " +
    "`threa search --what memos`.\n\n" +
    "Flags:\n" +
    "  --stream ref   limit to a source stream (stream_ id or #slug); repeatable\n" +
    "  --mine         only action items you owe (needs a personal key)\n" +
    "  --limit n      max results, <= 100 (default 20)\n" +
    "  --json         force JSON output\n" +
    "  --help         show this help",
  options: {
    stream: { type: "string", multiple: true },
    mine: { type: "boolean" },
    limit: { type: "string" },
  },
  run: (ctx, _positionals, values) =>
    search(ctx.client, ctx.resolver, {
      what: "memos",
      stream_ids: arrayFlag(values, "stream"),
      mine: boolFlag(values, "mine") || undefined,
      limit: intFlag(values, "limit", MEMO_LIMIT_MAX),
    }),
  render: (payload) => renderMemoResults(payload),
}

const getVerb: VerbSpec = {
  name: "get",
  summary: "Get a memo by id, with its source-message provenance",
  usage: "threa memos get <id>",
  help:
    "threa memos get <id>\n\n" +
    "Retrieve one memo by id, with its source stream and the source messages it was extracted from " +
    "(provenance). Find memos in the first place with `threa memos list` or `threa search --what memos`.\n\n" +
    "Flags:\n" +
    "  --json    force JSON output\n" +
    "  --help    show this help",
  options: {},
  run: async (ctx, positionals) => {
    const id = positionals[0]
    if (!id) throw new UsageError("memos get requires a <id> (a memo_ id)")
    const response = (await getMemo(ctx.client, id)) as Envelope<unknown>
    const [data] = (await enrichMemoOwners([response.data], ctx.resolver)) as unknown[]
    return { ...response, data }
  },
  render: renderMemoDetail,
}

const recallVerb: VerbSpec = {
  name: "recall",
  summary: "Recall the memos relevant to a message",
  usage: "threa memos recall <message>",
  help:
    "threa memos recall <message>\n\n" +
    "Pass the message you are about to answer; get back the few memos that help with it (at most 5), " +
    "scored for relevance by a model. Nothing comes back when memory holds nothing relevant. To explore " +
    "memory by idea or filter, use `threa search --what memos`.\n\n" +
    "Flags:\n" +
    "  --json    force JSON output\n" +
    "  --help    show this help",
  options: {},
  run: async (ctx, positionals) => {
    const message = positionals.join(" ").trim()
    if (!message) throw new UsageError("memos recall requires a <message>")
    const response = (await recallMemos(ctx.client, message)) as Envelope<unknown[]>
    return { ...response, data: await enrichMemoOwners(response.data, ctx.resolver) }
  },
  render: (payload) => renderMemoRecall(payload, "threa search --what memos"),
}

export const memosNoun: NounSpec = {
  name: "memos",
  summary: "List, recall, and get memos",
  verbs: [listVerb, recallVerb, getVerb],
}
