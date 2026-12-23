import { T3_ACCESS_MODES } from "./config"
import type { T3ToolName } from "./t3-client"

/**
 * T3 Code releases `bun run compat` passed against. The oldest is the floor: older releases are refused. A newer
 * unlisted release is accepted when its MCP tool schemas still carry `T3_CONTRACT`.
 */
export const TESTED_T3_VERSIONS: readonly string[] = ["0.1.6", "0.1.18-nightly.20261222.6640"]

const MODEL_SELECTION = ["instanceId", "model", "options"]
const IMAGE_ATTACHMENT = ["type=image", "id", "name", "mimeType", "sizeBytes"]

/** Every run status the connector knows; `RunStatus` is this list. */
export const RUN_STATUSES = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
] as const

/**
 * What the connector sends to and reads from each T3 tool, as schema paths: `a.b` nests, `a[]` is an array's items,
 * `a=v` needs `v` among the field's enum values. Enum values matter on results too: a renamed run status would leave
 * turns waiting on a status that never comes. Only paths T3's schema spells out can be listed: it declares
 * `modelSelection`'s members but not their shape, and four tools publish no output schema.
 */
export const T3_CONTRACT: Record<T3ToolName, { args: readonly string[]; result?: readonly string[] }> = {
  t3_thread_launch: {
    args: [
      "title",
      "message",
      ...under("runtimeMode=", T3_ACCESS_MODES),
      "projectId",
      "scratch",
      ...under("modelSelection.", MODEL_SELECTION),
      ...under("attachments[].", IMAGE_ATTACHMENT),
      ...under("workspaceStrategy.", ["type=worktree", "baseRef", "startFromOrigin"]),
    ],
    result: ["threadId", "runId"],
  },
  t3_thread_send: {
    args: ["threadId", "message", "mode=queue", "mode=steer", "clientRequestId"],
    result: ["runId", ...under("status=", RUN_STATUSES), "delivery"],
  },
  t3_thread_send_attachments: {
    args: ["threadId", "message", ...under("attachments[].", IMAGE_ATTACHMENT)],
    result: ["runId", ...under("status=", RUN_STATUSES)],
  },
  t3_attachment_prepare_upload: {
    args: under("upload.", ["type=image", "name", "mimeType", "sizeBytes"]),
    result: ["attachmentId", "relativeUrl"],
  },
  t3_thread_wait: {
    args: ["threadId", "runId", "timeoutMs"],
    result: ["runId", ...under("status=", [...RUN_STATUSES, "idle"]), "timedOut"],
  },
  t3_thread_read: {
    args: [
      "threadId",
      "view=activity",
      "afterPosition",
      "limit",
      "runLimit",
      "maxCharsPerItem",
      "itemId",
      "textOffset",
    ],
    result: [
      ...under("thread.", [
        "threadId",
        "title",
        ...under("status=", [...RUN_STATUSES, "idle"]),
        "latestRunId",
        "activeRunId",
        "providerInstanceId",
        "model",
        "archived",
      ]),
      ...under("recentRuns[].", ["runId", "ordinal", ...under("status=", RUN_STATUSES)]),
      ...under("items[].", [
        "position",
        "itemId",
        "runId",
        "visibility=local",
        "type",
        "status=failed",
        "title",
        "text",
        "nextTextOffset",
      ]),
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
    args: ["threadId", ...under("modelSelection.", MODEL_SELECTION)],
  },
  t3_thread_organize: {
    args: ["threadId", "action=archive"],
  },
  t3_thread_transfer: {
    args: ["action=fork", "threadId", "sourcePoint.type=latest_stable", "title"],
  },
  orchestrator_capabilities: {
    args: [],
    result: under("providers[].", [
      "providerInstanceId",
      "displayName",
      ...under("models[].", ["id", "label", "options[].id", "options[].values"]),
    ]),
  },
  t3_environment_read: {
    args: [],
    result: under("preferences.", ["defaultThreadEnvMode", "newWorktreesStartFromOrigin"]),
  },
}

function under(prefix: string, paths: readonly string[]): string[] {
  return paths.map((path) => prefix + path)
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
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i]! - right.core[i]!
  }
  const [leftIsRelease, rightIsRelease] = [!left.pre.length, !right.pre.length]
  if (leftIsRelease || rightIsRelease) return Number(leftIsRelease) - Number(rightIsRelease)
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const [x, y] = [left.pre[i]!, right.pre[i]!]
    if (x === y) continue
    const [xNumeric, yNumeric] = [/^\d+$/.test(x), /^\d+$/.test(y)]
    if (xNumeric && yNumeric) return Number(x) - Number(y)
    const numericRanksLower = xNumeric ? -1 : 1
    if (xNumeric !== yNumeric) return numericRanksLower
    return x < y ? -1 : 1
  }
  return left.pre.length - right.pre.length
}

function parseVersion(version: string): { core: number[]; pre: string[] } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  if (!match) return undefined
  return { core: match.slice(1, 4).map(Number), pre: match[4]?.split(".") ?? [] }
}
