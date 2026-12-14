import { readFileSync } from "node:fs"
import {
  callOperation,
  callOperationAwaitingApproval,
  checkApiCallInput,
  requireOperation,
  type ApiCallInput,
} from "../api-call"
import { ThreaApiError } from "../api-client"
import { loadApiIndex, searchOperations, type ApiOperation } from "../api-spec"
import { arrayFlag, boolFlag, stringFlag, UsageError, type CommandSpec } from "../output"
import { ToolInputError } from "../tools/result"

const USAGE =
  "threa api <operationId> [--path k=v ...] [--query k=v ...] [--data <json>|@file|-] [--wait-approval|--approval token] | threa api --list [filter]"

function pairs(values: string[] | undefined, flag: string): Array<[string, string]> {
  return (values ?? []).map((pair) => {
    const eq = pair.indexOf("=")
    if (eq <= 0) throw new UsageError(`--${flag} must be key=value, got "${pair}"`)
    return [pair.slice(0, eq), pair.slice(eq + 1)]
  })
}

function queryFlag(values: string[] | undefined): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {}
  for (const [key, value] of pairs(values, "query")) {
    const prior = query[key]
    query[key] = prior === undefined ? value : [...(Array.isArray(prior) ? prior : [prior]), value]
  }
  return query
}

async function dataText(raw: string, readStdin: () => Promise<string>): Promise<string> {
  if (raw === "-") return readStdin()
  if (raw.startsWith("@")) return readFileSync(raw.slice(1), "utf8")
  return raw
}

async function dataFlag(raw: string | undefined, readStdin: () => Promise<string>): Promise<unknown> {
  if (raw === undefined) return undefined
  const text = await dataText(raw, readStdin)
  try {
    return JSON.parse(text)
  } catch {
    throw new UsageError(`--data must be JSON (inline, @file or - for stdin), got ${JSON.stringify(text.slice(0, 80))}`)
  }
}

export function parseApiArgs(values: Record<string, unknown>, data: unknown): ApiCallInput {
  const approvalToken = stringFlag(values, "approval")
  if (approvalToken && boolFlag(values, "wait-approval")) {
    throw new UsageError("--approval retries an approved call; --wait-approval asks and waits. Pass one.")
  }
  const idempotencyKey = stringFlag(values, "idempotency-key")
  return {
    path: Object.fromEntries(pairs(arrayFlag(values, "path"), "path")),
    query: queryFlag(arrayFlag(values, "query")),
    ...(data === undefined ? {} : { body: data }),
    ...(approvalToken ? { approvalToken } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  }
}

function checkInvocation(op: ApiOperation, input: ApiCallInput): void {
  try {
    checkApiCallInput(op, input)
  } catch (error) {
    if (!(error instanceof ToolInputError)) throw error
    throw new UsageError(error.message, error.hint === undefined ? {} : { hint: error.hint })
  }
}

function approvalHint(error: ThreaApiError): ToolInputError {
  const approvalId = String(error.details?.approvalId ?? "<approvalId>")
  return new ToolInputError("APPROVAL_REQUIRED", error.message, {
    hint:
      "Ask your human to approve the card Threa posted to them. Then run " +
      `\`threa api getApproval --path approvalId=${approvalId}\` until its status is approved, and rerun this exact ` +
      "command with --approval <token>. Pass --wait-approval up front to ask, wait and retry in one step.",
    ...(error.details ? { details: error.details } : {}),
  })
}

function renderList(payload: unknown): string {
  const p = payload as { version: string; operations: ApiOperation[] }
  if (p.operations.length === 0) return "(no matching operations)"
  const width = Math.max(...p.operations.map((op) => op.operationId.length))
  const lines = p.operations.map((op) => {
    const scopes = op.scopes.length > 0 ? `  [${op.scopes.join(", ")}]` : ""
    const gated = op.approvalGated ? "  (may need approval)" : ""
    return `${op.operationId.padEnd(width)}  ${op.method} ${op.path}${scopes}${gated}  ${op.summary}`
  })
  return [...lines, "", `API ${p.version}. Params and body schemas: threa api --list <operationId> --json`].join("\n")
}

export const apiCommand: CommandSpec = {
  name: "api",
  summary: "Call any public API operation by operationId, or --list them",
  usage: USAGE,
  help:
    "threa api <operationId> [flags]\n" +
    "threa api --list [filter]\n\n" +
    "Calls any operation in the Threa public API (the bundled OpenAPI spec) and prints the JSON response. The\n" +
    "workspace comes from config. Writes carry an Idempotency-Key, reused on the client's own retries.\n" +
    "--list finds operations: every filter word must appear in the operationId, path, summary, tag or scopes.\n\n" +
    "Some calls need a human's approval: the first try fails with APPROVAL_REQUIRED and an approvalId, and\n" +
    "Threa posts an Approve/Deny card to the key's owner.\n\n" +
    "Flags:\n" +
    "  --list                  list operations matching the positional filter (no API call)\n" +
    "  --path k=v              a path parameter (repeatable)\n" +
    "  --query k=v             a query parameter (repeatable; repeat a key for an array)\n" +
    "  --data json|@file|-     the JSON request body, inline, from a file, or from stdin\n" +
    "  --wait-approval         on APPROVAL_REQUIRED, poll until the human answers, then retry with the token\n" +
    "  --approval token        retry an approved call with the token getApproval returned\n" +
    "  --idempotency-key k     reuse a key to retry a write safely across invocations\n" +
    "  --json                  force JSON output\n" +
    "  --help                  show this help",
  options: {
    list: { type: "boolean" },
    path: { type: "string", multiple: true },
    query: { type: "string", multiple: true },
    data: { type: "string" },
    "wait-approval": { type: "boolean" },
    approval: { type: "string" },
    "idempotency-key": { type: "string" },
  },
  noConfig: (values) => values.list === true,
  run: async (ctx, positionals, values) => {
    const index = loadApiIndex()
    if (boolFlag(values, "list")) {
      return { version: index.version, operations: searchOperations(index, positionals.join(" ")) }
    }
    const operationId = positionals[0]
    if (!operationId) throw new UsageError("api needs an <operationId>; find one with threa api --list <filter>")
    if (positionals.length > 1) throw new UsageError(`api takes one <operationId>, got ${positionals.join(" ")}`)
    const op = requireOperation(index, operationId)
    const input = parseApiArgs(values, await dataFlag(stringFlag(values, "data"), ctx.readStdin))
    checkInvocation(op, input)
    try {
      return boolFlag(values, "wait-approval")
        ? await callOperationAwaitingApproval(ctx.client, index, op, input)
        : await callOperation(ctx.client, index, op, input)
    } catch (error) {
      if (error instanceof ThreaApiError && error.code === "APPROVAL_REQUIRED") throw approvalHint(error)
      throw error
    }
  },
  render: (payload) => {
    const p = payload as { operations?: unknown }
    return Array.isArray(p.operations) ? renderList(payload) : JSON.stringify(payload, null, 2)
  },
}
