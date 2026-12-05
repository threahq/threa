import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { ThreaApiClient } from "../api-client"
import { listEmojis } from "../ops"
import { EMOJI_TYPE_FILTERS } from "./constants"
import { runTool } from "./result"

export function registerEmojiTools(server: McpServer, client: ThreaApiClient): void {
  server.registerTool(
    "list_emoji",
    {
      title: "List emoji",
      description:
        "List the emoji this workspace offers, ordered by shortcode. Each entry's `shortcode` (`:name:`) is what " +
        "to write in message text; `type` is `native` (with the Unicode `emoji`) or `custom` " +
        "(the workspace's own uploads, with an `imageUrl`). `type` filters to one kind (default `all`); " +
        "`query` matches shortcodes, aliases and search keywords, with or without colons. Page by passing the " +
        "previous response's `cursor` value back as `after`; `hasMore` tells you when to stop. limit ≤ 200 " +
        "(default 50).\n\n" +
        "`most_used: true` returns only the emoji the key's owner uses most, most-used first. Use it when writing " +
        "or reacting on behalf of the key's owner, to pick emoji the way they would. It is one page of at most " +
        "`limit` entries with no cursor, so leave out `after`; `type` and `query` still filter. It needs a user " +
        "key: a bot key gets USER_KEY_REQUIRED, which means there is no person whose usage to read, not an empty " +
        "history.",
      inputSchema: {
        most_used: z.boolean().optional(),
        type: z.enum(EMOJI_TYPE_FILTERS).optional(),
        query: z.string().optional(),
        after: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async ({ most_used, type, query, after, limit }) =>
      runTool(() => listEmojis(client, { mostUsed: most_used, type, query, after, limit }))
  )
}
