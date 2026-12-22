import { T3_ACCESS_MODES } from "./config"
import type { T3ToolName } from "./t3-client"

/**
 * T3 Code releases `bun run compat` passed against. The oldest is the floor: older releases are refused. A newer
 * unlisted release is accepted when its MCP tool schemas still carry `T3_CONTRACT`.
 */
export const TESTED_T3_VERSIONS: readonly string[] = ["0.1.6", "0.1.18-nightly.20261222.6640"]

/**
 * What the connector sends to and reads from each T3 tool, as schema paths: `a.b` nests, `a[]` is an array's items,
 * `a=v` needs `v` among the field's enum values. Only paths T3's schema spells out can be listed: it declares
 * `modelSelection`'s members but not their shape, and four tools publish no output schema.
 */
export const T3_CONTRACT: Record<T3ToolName, { args: readonly string[]; result?: readonly string[] }> = {
  t3_thread_launch: {
    args: [
      "title",
      "message",
      ...T3_ACCESS_MODES.map((mode) => `runtimeMode=${mode}`),
      "projectId",
      "scratch",
      ...modelSelection("modelSelection"),
      ...imageAttachments("attachments[]"),
      "workspaceStrategy.type=worktree",
      "workspaceStrategy.baseRef",
      "workspaceStrategy.startFromOrigin",
    ],
    result: ["threadId", "runId"],
  },
  t3_thread_send: {
    args: ["threadId", "message", "mode=queue", "mode=steer", "clientRequestId"],
    result: ["runId", "status", "delivery"],
  },
  t3_thread_send_attachments: {
    args: ["threadId", "message", ...imageAttachments("attachments[]")],
    result: ["runId", "status"],
  },
  t3_attachment_prepare_upload: {
    args: ["upload.type=image", "upload.name", "upload.mimeType", "upload.sizeBytes"],
    result: ["attachmentId", "relativeUrl"],
  },
  t3_thread_wait: {
    args: ["threadId", "runId", "timeoutMs"],
    result: ["runId", "status", "timedOut"],
  },
  t3_thread_read: {
    args: ["threadId", "view=activity", "afterPosition", "limit", "maxCharsPerItem", "itemId", "textOffset"],
    result: [
      ...["threadId", "title", "status", "latestRunId", "activeRunId", "providerInstanceId", "model", "archived"].map(
        (field) => `thread.${field}`
      ),
      ...["runId", "ordinal", "status"].map((field) => `recentRuns[].${field}`),
      ...["position", "itemId", "runId", "visibility", "type", "status", "title", "text", "nextTextOffset"].map(
        (field) => `items[].${field}`
      ),
      "nextPosition",
      "hasMore",
    ],
  },
  t3_thread_interrupt: {
    args: ["threadId", "runId", "reason"],
    result: ["status"],
  },
  t3_pending_request: {
    args: ["action=list", "action=read", "action=respond", "threadId", "requestId", "answers"],
  },
  t3_thread_configure: {
    args: ["threadId", ...modelSelection("modelSelection")],
  },
  t3_thread_organize: {
    args: ["threadId", "action=archive"],
  },
  t3_thread_transfer: {
    args: ["action=fork", "threadId", "sourcePoint.type=latest_stable", "title"],
  },
  orchestrator_capabilities: {
    args: [],
    result: [
      "providers[].providerInstanceId",
      "providers[].displayName",
      "providers[].models[].id",
      "providers[].models[].label",
      "providers[].models[].options[].id",
      "providers[].models[].options[].values",
    ],
  },
  t3_environment_read: {
    args: [],
    result: ["preferences.defaultThreadEnvMode", "preferences.newWorktreesStartFromOrigin"],
  },
}

function modelSelection(path: string): string[] {
  return ["instanceId", "model", "options"].map((field) => `${path}.${field}`)
}

function imageAttachments(path: string): string[] {
  return ["type=image", "id", "name", "mimeType", "sizeBytes"].map((field) => `${path}.${field}`)
}

interface Schema {
  properties?: Record<string, Schema>
  items?: Schema
  enum?: unknown[]
  anyOf?: Schema[]
}

interface ListedTool {
  name?: unknown
  inputSchema?: Schema
  outputSchema?: Schema
}

/** Every `T3_CONTRACT` entry a server's `tools/list` answer lacks, e.g. `t3_thread_send(mode=steer)`. */
export function contractGaps(tools: unknown): string[] {
  const listed = new Map(
    (Array.isArray(tools) ? (tools as ListedTool[]) : []).map((tool) => [tool.name, tool] as const)
  )
  return Object.entries(T3_CONTRACT).flatMap(([name, { args, result = [] }]) => {
    const tool = listed.get(name)
    if (!tool) return [name]
    return [
      ...args.filter((path) => !declares(tool.inputSchema, path)).map((path) => `${name}(${path})`),
      ...result.filter((path) => !declares(tool.outputSchema, path)).map((path) => `${name} → ${path}`),
    ]
  })
}

function declares(schema: Schema | undefined, path: string): boolean {
  const [field = "", value] = path.split("=")
  let nodes = schema ? [schema] : []
  for (const segment of field.split(".")) {
    const name = segment.replace(/\[\]$/, "")
    nodes = nodes.flatMap(alternatives).flatMap((node) => node.properties?.[name] ?? [])
    if (segment !== name) nodes = nodes.flatMap(alternatives).flatMap((node) => node.items ?? [])
  }
  if (value === undefined) return nodes.length > 0
  return nodes.flatMap(alternatives).some((node) => node.enum?.includes(value))
}

function alternatives(schema: Schema): Schema[] {
  return [schema, ...(schema.anyOf ?? []).flatMap(alternatives)]
}

/** Semver precedence of `a` against `b`, prerelease tags included; `undefined` when either is not `x.y.z[-pre]`. */
export function compareVersions(a: string, b: string): number | undefined {
  const [left, right] = [parseVersion(a), parseVersion(b)]
  if (!left || !right) return undefined
  for (let i = 0; i < 3; i++) if (left.core[i] !== right.core[i]) return left.core[i]! - right.core[i]!
  if (!left.pre.length || !right.pre.length) return right.pre.length - left.pre.length
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const [x, y] = [left.pre[i]!, right.pre[i]!]
    if (x === y) continue
    // Numeric identifiers compare as numbers; in ASCII they also sort before alphanumeric ones, as semver wants.
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) return Number(x) - Number(y)
    return x < y ? -1 : 1
  }
  return left.pre.length - right.pre.length
}

function parseVersion(version: string): { core: number[]; pre: string[] } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  if (!match) return undefined
  return { core: match.slice(1, 4).map(Number), pre: match[4]?.split(".") ?? [] }
}
