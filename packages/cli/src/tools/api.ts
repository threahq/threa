import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { callOperation, requireOperation } from "../api-call"
import { ThreaApiError, type ThreaApiClient } from "../api-client"
import { loadApiIndex, searchOperations } from "../api-spec"
import { runTool, ToolInputError } from "./result"

const SEARCH_LIMIT_MAX = 50

export function registerApiTools(server: McpServer, client: ThreaApiClient): void {
  server.registerTool(
    "api_search",
    {
      title: "Find public API operations",
      description:
        "Search the Threa public API for operations api_call can run, including admin ones (members, invitations, " +
        "API keys, bots, integrations, audit). Every word of `query` must appear in the operationId, path, summary, " +
        "tag or scopes; an empty query lists everything. Each match carries method, path, scopes, approvalGated, " +
        "params (path and query) and the JSON body schema.",
      inputSchema: {
        query: z.string(),
        limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional(),
      },
    },
    async ({ query, limit }) =>
      runTool(async () => {
        const index = loadApiIndex()
        const matches = searchOperations(index, query)
        const shown = matches.slice(0, limit ?? 10)
        return { version: index.version, total: matches.length, operations: shown }
      })
  )

  server.registerTool(
    "api_call",
    {
      title: "Call a public API operation",
      description:
        "Run any Threa public API operation by operationId (find it with api_search) against this server's " +
        "workspace; workspaceId fills itself. `path` holds path parameters, `query` query parameters (an array " +
        "repeats the key), `body` the JSON request body. Writes carry an Idempotency-Key; pass `idempotency_key` " +
        "to retry one safely across calls. A gated call fails with APPROVAL_REQUIRED and details.approvalId: tell " +
        "your human to approve the card Threa posted to them, poll api_call getApproval with path { approvalId } " +
        "until status is approved, then repeat the identical call with `approval_token` set to its token.",
      inputSchema: {
        operation_id: z.string().min(1),
        path: z.record(z.string(), z.string()).optional(),
        query: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
        body: z.unknown().optional(),
        approval_token: z.string().optional(),
        idempotency_key: z.string().optional(),
      },
    },
    async ({ operation_id, path, query, body, approval_token, idempotency_key }) =>
      runTool(async () => {
        const index = loadApiIndex()
        const op = requireOperation(index, operation_id)
        try {
          return await callOperation(client, index, op, {
            path,
            query,
            body,
            ...(approval_token ? { approvalToken: approval_token } : {}),
            ...(idempotency_key ? { idempotencyKey: idempotency_key } : {}),
          })
        } catch (error) {
          if (!(error instanceof ThreaApiError) || error.code !== "APPROVAL_REQUIRED") throw error
          throw new ToolInputError("APPROVAL_REQUIRED", error.message, {
            hint:
              "Ask your human to approve the card Threa posted to them. Poll api_call getApproval with path " +
              "{ approvalId } until status is approved, then repeat this identical call with approval_token set to " +
              "the token it returns. denied or expired is final.",
            ...(error.details ? { details: error.details } : {}),
          })
        }
      })
  )
}
