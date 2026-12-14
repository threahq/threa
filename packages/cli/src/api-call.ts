import { ThreaApiError, type ThreaApiClient } from "./api-client"
import { searchOperations, findOperation, type ApiIndex, type ApiOperation } from "./api-spec"
import { APPROVAL_HEADER, IDEMPOTENCY_KEY_HEADER, VERSION_HEADER } from "./tools/constants"
import { buildQuery, ToolInputError } from "./tools/result"

const APPROVAL_POLL_DELAYS_MS = [2_000, 3_000, 5_000, 8_000, 10_000] as const

export interface ApiCallInput {
  path?: Record<string, string>
  query?: Record<string, string | string[]>
  body?: unknown
  approvalToken?: string
  idempotencyKey?: string
}

export function requireOperation(index: ApiIndex, operationId: string): ApiOperation {
  const op = findOperation(index, operationId)
  if (!op) {
    const near = searchOperations(index, operationId)
      .slice(0, 5)
      .map((o) => o.operationId)
    throw new ToolInputError("UNKNOWN_OPERATION", `no API operation "${operationId}"`, {
      hint: near.length > 0 ? `Did you mean: ${near.join(", ")}?` : "Search the operations to find its operationId.",
    })
  }
  if (op.unsupported) {
    throw new ToolInputError("UNSUPPORTED_OPERATION", `${op.operationId} ${op.unsupported}, not JSON`, {
      hint: "Use the dedicated attachments command or tool for uploads and downloads.",
    })
  }
  return op
}

function requestPath(op: ApiOperation, input: ApiCallInput): string {
  const given = input.path ?? {}
  const declared = op.params.filter((p) => p.in === "path").map((p) => p.name)
  const unknown = Object.keys(given).filter((name) => !declared.includes(name))
  if (unknown.length > 0) {
    throw new ToolInputError("INVALID_ARGUMENT", `${op.operationId} has no path parameter ${unknown.join(", ")}`, {
      hint: `Its path parameters: ${declared.join(", ") || "none"}.`,
    })
  }
  const missing = declared.filter((name) => !given[name])
  if (missing.length > 0) {
    throw new ToolInputError("INVALID_ARGUMENT", `${op.operationId} needs path parameter ${missing.join(", ")}`, {
      hint: `Path: ${op.path}`,
    })
  }
  const path = op.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(given[name]!))
  return `${path}${buildQuery(input.query ?? {})}`
}

export function checkApiCallInput(op: ApiOperation, input: ApiCallInput): string {
  if (op.body?.required && input.body === undefined) {
    throw new ToolInputError("INVALID_ARGUMENT", `${op.operationId} needs a JSON request body`)
  }
  if (!op.body && input.body !== undefined) {
    throw new ToolInputError("INVALID_ARGUMENT", `${op.operationId} takes no request body`, {
      hint: `${op.method} ${op.path} reads only path and query parameters.`,
    })
  }
  return requestPath(op, input)
}

export async function callOperation(
  client: ThreaApiClient,
  index: ApiIndex,
  op: ApiOperation,
  input: ApiCallInput
): Promise<unknown> {
  const path = checkApiCallInput(op, input)
  const headers: Record<string, string> = { [VERSION_HEADER]: index.version }
  if (input.approvalToken) headers[APPROVAL_HEADER] = input.approvalToken
  if (input.idempotencyKey) headers[IDEMPOTENCY_KEY_HEADER] = input.idempotencyKey
  return client.send(op.method, path, input.body, headers)
}

interface Approval {
  id: string
  status: "pending" | "approved" | "denied" | "expired" | "consumed"
  expiresAt: string | null
  token?: string
  note?: string | null
}

export interface AnsweredApproval {
  id: string
  note: string | null
}

export interface ApprovedCallResult {
  result: unknown
  approval: AnsweredApproval | null
}

async function awaitApproval(
  client: ThreaApiClient,
  approvalId: string
): Promise<{ token: string; note: string | null }> {
  for (let attempt = 0; ; attempt++) {
    await client.sleep(APPROVAL_POLL_DELAYS_MS[Math.min(attempt, APPROVAL_POLL_DELAYS_MS.length - 1)]!)
    const { data } = await client.get<{ data: Approval }>(`/approvals/${encodeURIComponent(approvalId)}`)
    if (data.status === "pending") continue
    const note = data.note ?? null
    if (data.status === "approved" && data.token) return { token: data.token, note }
    const message = `approval ${approvalId} is ${data.status}`
    throw new ToolInputError(`APPROVAL_${data.status.toUpperCase()}`, note ? `${message}: ${note}` : message, {
      hint:
        data.status === "denied" || data.status === "expired"
          ? "Call again to ask anew."
          : "The one-time token was already collected; call again to ask anew.",
      details: { approvalId, note },
    })
  }
}

export async function callOperationAwaitingApproval(
  client: ThreaApiClient,
  index: ApiIndex,
  op: ApiOperation,
  input: ApiCallInput
): Promise<ApprovedCallResult> {
  const keyed = op.method === "GET" ? input : { ...input, idempotencyKey: input.idempotencyKey ?? crypto.randomUUID() }
  try {
    return { result: await callOperation(client, index, op, keyed), approval: null }
  } catch (error) {
    const approvalId = error instanceof ThreaApiError ? error.details?.approvalId : undefined
    if (!(error instanceof ThreaApiError) || error.code !== "APPROVAL_REQUIRED" || typeof approvalId !== "string") {
      throw error
    }
    const { token, note } = await awaitApproval(client, approvalId)
    const result = await callOperation(client, index, op, { ...keyed, approvalToken: token })
    return { result, approval: { id: approvalId, note } }
  }
}
