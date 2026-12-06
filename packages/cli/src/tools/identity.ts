import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { ThreaApiClient } from "../api-client"
import { whoami, type Binding } from "../ops"
import { runTool } from "./result"

const THREA_WHOAMI_DESCRIPTION =
  "Return the authenticated principal for the configured API key (user or bot), the resolved API " +
  "version info, and the base URL and workspace this server is bound to. Use it to confirm the key " +
  "works and to discover your identity before other calls."

export function registerIdentityTools(
  server: McpServer,
  client: ThreaApiClient,
  config: Binding,
  description = THREA_WHOAMI_DESCRIPTION
): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description,
    },
    async () => runTool(() => whoami(client, config))
  )
}
