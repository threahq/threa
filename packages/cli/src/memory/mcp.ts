import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { MEMORY_API, ThreaApiClient } from "../api-client"
import { registerIdentityTools } from "../tools/identity"
import { registerMemoTools, registerSearchMemosTool } from "../tools/memos"
import type { MemoryConfig } from "./config"
import { registerConversationTools } from "./conversations"
import { registerSearchMessagesTool } from "./messages"

const INSTRUCTIONS =
  "Memory MCP server for one workspace, bound from this server's config; no tool takes a workspace id. " +
  "A memo is a decision, learning, procedure, action item or other piece of knowledge captured from the " +
  "team's conversations, and it cites the source messages it came from. Use search_memos to explore by idea " +
  "or filter, or to browse recent memos with no query; use recall_memos once with the message you are about " +
  "to answer to get the few memos that help with it. get_memo returns one memo with its source messages and a " +
  "link back to each original. Memos are the extracted knowledge; the messages are the raw record. Use " +
  "search_messages to find what was actually said: each hit names its author and channel and carries a " +
  "permalink that opens the message in its source. Messages are grouped into conversations: list_conversations " +
  "browses them, and read_conversation opens one with its messages, such as the conversation a search hit's " +
  "cluster names. Results are JSON; failures are isError results carrying " +
  "{ code, message, hint? }. A memo you cannot read is a 404, the same as one that does not exist."

export function createMemoryMcpServer(config: MemoryConfig): McpServer {
  const server = new McpServer({ name: "memory", version: "0.1.0" }, { instructions: INSTRUCTIONS })
  const client = new ThreaApiClient({ ...config, product: MEMORY_API })
  registerSearchMemosTool(server, client)
  registerSearchMessagesTool(server, client)
  registerMemoTools(server, client, "search_memos")
  registerConversationTools(server, client)
  registerIdentityTools(
    server,
    client,
    config,
    "Return the user the configured API key belongs to, and the base URL and workspace this server is bound " +
      "to. Use it to confirm the key works."
  )
  return server
}

export async function serveMemoryMcp(config: MemoryConfig): Promise<void> {
  await createMemoryMcpServer(config).connect(new StdioServerTransport())
  process.stderr.write(`[memory] mcp serve connected; workspace ${config.workspaceId} at ${config.baseUrl}\n`)
}
