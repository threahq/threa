import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { ThreaApiClient } from "../api-client"
import { getMemo, ISO_INSTANT_FORMAT, MEMO_LIMIT_MAX, recallMemos, searchMemos, toIsoInstant } from "../ops"
import { KNOWLEDGE_TYPES, MEMO_TYPES } from "./constants"
import { runTool, ToolInputError } from "./result"

/** `searchTool` names the tool that finds memos on this server: `search` (what: 'memos') on threa, `search_memos` on memory. */
export function registerMemoTools(
  server: McpServer,
  client: ThreaApiClient,
  searchTool = "the `search` tool (what: 'memos')"
): void {
  server.registerTool(
    "get_memo",
    {
      title: "Get a memo",
      description:
        "Retrieve one memo by id, together with its source stream and the source messages it was extracted " +
        "from (provenance, each with a permalink back to the original message when its source has one) plus " +
        "any successor memo id. Use this to trace a memory back to the exact conversation that produced it. " +
        `Find memos in the first place with ${searchTool}.`,
      inputSchema: {
        memo_id: z.string(),
      },
    },
    async ({ memo_id }) => runTool(() => getMemo(client, memo_id))
  )

  server.registerTool(
    "recall_memos",
    {
      title: "Recall memos for a message",
      description:
        "Pass the message you are about to answer and get back the few memos that actually help with it, " +
        "scored for relevance (at most 5). An empty `data` with outcome 'nothing_relevant' or 'no_candidates' " +
        "means memory holds nothing useful for it; 'unscored', 'timeout' or 'failed' mean recall could not " +
        `judge, so fall back to ${searchTool}. Each call runs a model, so recall once per ` +
        "message rather than per idea; search to explore.",
      inputSchema: {
        message: z.string().min(1),
      },
    },
    async ({ message }) => runTool(() => recallMemos(client, message))
  )
}

export function registerSearchMemosTool(server: McpServer, client: ThreaApiClient): void {
  server.registerTool(
    "search_memos",
    {
      title: "Search memos",
      description:
        "Search the team's memory: memos are decisions, learnings, procedures, context, references and action " +
        "items captured from the team's conversations, each citing the source messages it came from. Search " +
        "this before asking a human. query is meaning-based and optional: leave it out to browse the most " +
        "recent memos. `exact: true` (or a query wrapped in double quotes) matches a literal phrase. Filters: " +
        "memo_type (message vs. conversation source), knowledge_type, tags, `mine: true` (only action items " +
        "the key's user owes), before/after (ISO-8601 datetimes, " +
        "matched against when the source messages were posted, not when the memo was captured), limit (≤100, " +
        "default 20). Results are { data: [{ memo, sourceStream, rootStream }] }; memo.sourceMessageIds lists " +
        "the cited messages, and get_memo returns them with links back to the originals. An action item's " +
        "memo.ownerUserId and memo.dueAt (ISO-8601) name who owes it and when, when the conversation made " +
        "that clear; the row's owner is { id, name } for an owner the service can name, otherwise null.",
      inputSchema: {
        query: z.string().optional(),
        exact: z.boolean().optional(),
        memo_type: z.array(z.enum(MEMO_TYPES)).optional(),
        knowledge_type: z.array(z.enum(KNOWLEDGE_TYPES)).optional(),
        tags: z.array(z.string()).optional(),
        mine: z.boolean().optional(),
        before: z.string().optional(),
        after: z.string().optional(),
        limit: z.number().int().min(1).max(MEMO_LIMIT_MAX).optional(),
      },
    },
    async (args) =>
      runTool(() =>
        searchMemos(client, {
          ...args,
          before: instantArg("before", args.before),
          after: instantArg("after", args.after),
        })
      )
  )
}

export function instantArg(name: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const instant = toIsoInstant(value)
  if (instant === undefined) {
    throw new ToolInputError("INVALID_ARGUMENT", `${name} must be ${ISO_INSTANT_FORMAT}, got "${value}"`)
  }
  return instant
}
