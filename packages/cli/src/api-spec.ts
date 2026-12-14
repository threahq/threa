import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { HttpMethod } from "./api-client"

export const API_INDEX_FILE = "api-index.json"
const WORKSPACE_PREFIX = "/api/v1/workspaces/{workspaceId}"
const METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"]

export interface ApiParam {
  name: string
  in: "path" | "query"
  required: boolean
  description?: string
  schema?: unknown
}

export interface ApiOperation {
  operationId: string
  method: HttpMethod
  /** Relative to the key's workspace: `/invitations/{invitationId}`. */
  path: string
  summary: string
  description?: string
  tag?: string
  scopes: string[]
  /** A user key gets 403 APPROVAL_REQUIRED until its owner approves the call in Threa. */
  approvalGated: boolean
  params: ApiParam[]
  body?: { required: boolean; schema: unknown }
  /** Set when the call sends or returns something other than JSON, so only its dedicated command can make it. */
  unsupported?: string
}

export interface ApiIndex {
  /** The API version the spec describes; generic calls pin it so responses match these shapes. */
  version: string
  operations: ApiOperation[]
}

interface SpecParam {
  name?: string
  in?: string
  required?: boolean
  description?: string
  schema?: unknown
}

interface SpecOperation {
  operationId?: string
  summary?: string
  description?: string
  tags?: string[]
  security?: Array<Record<string, string[]>>
  parameters?: Array<SpecParam & { $ref?: string }>
  requestBody?: { required?: boolean; content?: Record<string, { schema?: unknown }> }
  responses?: Record<string, { content?: Record<string, unknown> }>
}

interface OpenApiSpec {
  info: { version: string }
  paths: Record<string, Record<string, SpecOperation>>
}

function withoutSchemaKeyword(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutSchemaKeyword)
  if (!node || typeof node !== "object") return node
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => key !== "$schema")
      .map(([key, value]) => [key, withoutSchemaKeyword(value)])
  )
}

function unsupportedReason(op: SpecOperation): string | undefined {
  const requestTypes = Object.keys(op.requestBody?.content ?? {})
  if (requestTypes.some((type) => type !== "application/json")) return `sends ${requestTypes.join(", ")}`
  const responseTypes = Object.entries(op.responses ?? {})
    .filter(([status]) => status.startsWith("2"))
    .flatMap(([, response]) => Object.keys(response.content ?? {}))
  const binary = responseTypes.find((type) => type !== "application/json")
  return binary ? `returns ${binary}` : undefined
}

export function buildApiIndex(spec: OpenApiSpec): ApiIndex {
  const operations: ApiOperation[] = []
  for (const [fullPath, item] of Object.entries(spec.paths)) {
    if (!fullPath.startsWith(WORKSPACE_PREFIX)) continue
    for (const [verb, op] of Object.entries(item)) {
      const method = verb.toUpperCase() as HttpMethod
      if (!METHODS.includes(method) || !op.operationId) continue
      const specParams = op.parameters ?? []
      const params = specParams
        .filter((p): p is SpecParam & { name: string; in: "path" | "query" } =>
          Boolean(p.name && (p.in === "query" || (p.in === "path" && p.name !== "workspaceId")))
        )
        .map((p) => ({
          name: p.name,
          in: p.in,
          required: p.required === true,
          ...(p.description ? { description: p.description } : {}),
          ...(p.schema ? { schema: withoutSchemaKeyword(p.schema) } : {}),
        }))
      const bodySchema = op.requestBody?.content?.["application/json"]?.schema
      const unsupported = unsupportedReason(op)
      operations.push({
        operationId: op.operationId,
        method,
        path: fullPath.slice(WORKSPACE_PREFIX.length) || "/",
        summary: op.summary ?? "",
        ...(op.description ? { description: op.description } : {}),
        ...(op.tags?.[0] ? { tag: op.tags[0] } : {}),
        scopes: (op.security ?? []).flatMap((entry) => Object.values(entry).flat()),
        approvalGated: specParams.some((p) => p.in === "header" && p.name === "Threa-Approval"),
        params,
        ...(bodySchema
          ? { body: { required: op.requestBody?.required === true, schema: withoutSchemaKeyword(bodySchema) } }
          : {}),
        ...(unsupported ? { unsupported } : {}),
      })
    }
  }
  return { version: spec.info.version, operations }
}

const here = dirname(fileURLToPath(import.meta.url))
let cached: ApiIndex | undefined

/** A checkout builds the index from the repo's spec; the published package reads the one its build wrote beside the bin. */
export function loadApiIndex(): ApiIndex {
  cached ??= import.meta.url.endsWith(".ts")
    ? buildApiIndex(JSON.parse(readFileSync(resolve(here, "../../../docs/public-api/openapi.json"), "utf8")))
    : (JSON.parse(readFileSync(join(here, API_INDEX_FILE), "utf8")) as ApiIndex)
  return cached
}

function haystack(op: ApiOperation): string {
  return [op.operationId, op.method, op.path, op.summary, op.tag ?? "", ...op.scopes].join(" ").toLowerCase()
}

/** Every whitespace-separated term must appear in the operationId, path, summary, tag or scopes. */
export function searchOperations(index: ApiIndex, query: string): ApiOperation[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = index.operations.filter((op) => terms.every((term) => haystack(op).includes(term)))
  const exact = matches.filter((op) => op.operationId.toLowerCase() === query.trim().toLowerCase())
  return [...exact, ...matches.filter((op) => !exact.includes(op))]
}

export function findOperation(index: ApiIndex, operationId: string): ApiOperation | undefined {
  return (
    index.operations.find((op) => op.operationId === operationId) ??
    index.operations.find((op) => op.operationId.toLowerCase() === operationId.toLowerCase())
  )
}
