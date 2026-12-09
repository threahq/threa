const WORKSPACE_PREFIX = "/api/v1/workspaces/{workspaceId}"
const RUN_PREFIX = "/api/v1/workspaces/{{workspaceId}}"

export interface RunConfig {
  method: string
  path: string
  body?: string
}

const RUNS: Record<string, RunConfig> = {
  getMe: { method: "GET", path: `{{baseUrl}}${RUN_PREFIX}/me` },
  listMyBots: { method: "GET", path: `{{baseUrl}}${RUN_PREFIX}/me/bots` },
  listStreams: { method: "GET", path: `{{baseUrl}}${RUN_PREFIX}/streams?type=channel&limit=20` },
  listUsers: { method: "GET", path: `{{baseUrl}}${RUN_PREFIX}/users?limit=20` },
  searchMessages: {
    method: "POST",
    path: `{{baseUrl}}${RUN_PREFIX}/messages/search`,
    body: JSON.stringify({ query: "auth", semantic: true, exact: false, limit: 5 }),
  },
  searchMemos: {
    method: "POST",
    path: `{{baseUrl}}${RUN_PREFIX}/memos/search`,
    body: JSON.stringify({ query: "auth", limit: 5 }),
  },
  searchAttachments: {
    method: "POST",
    path: `{{baseUrl}}${RUN_PREFIX}/attachments/search`,
    body: JSON.stringify({ query: "auth", limit: 5 }),
  },
}

const TAG_RECIPES: Record<string, { href: string; label: string }[]> = {
  Streams: [{ href: "/developers/recipes#ci-notify", label: "Notify a stream from CI" }],
  Messages: [
    { href: "/developers/recipes#ci-notify", label: "Notify a stream from CI" },
    { href: "/developers/recipes#mirror-search", label: "Mirror a search into your own tool" },
  ],
  Memos: [{ href: "/developers/recipes#decisions", label: "Find out what was decided, and why" }],
  "Bot runtimes": [{ href: "/developers/recipes#local-agent", label: "Connect your local agent" }],
  "Bot invocations": [{ href: "/developers/recipes#local-agent", label: "Connect your local agent" }],
}

const TAG_HINT: Record<string, string> = {
  Identity: "user",
  Streams: "stream",
  Messages: "message",
  Memos: "memo",
  Attachments: "attachment",
  Users: "user",
  Labels: "label",
  "Bot runtimes": "bot",
  "Bot invocations": "invocation",
}

interface RawOp {
  operationId?: string
  tags?: string[]
  summary?: string
}

export interface ReferenceOp {
  path: string
  method: string
  op: RawOp
  anchor: string
  run?: RunConfig
  hint: string
}

export interface ReferenceGroup {
  tag: string
  slug: string
  desc?: string
  recipes?: { href: string; label: string }[]
  ops: ReferenceOp[]
}

export interface ReferenceSection {
  id: string
  label: string
  group: string
}

const shortPath = (p: string) => p.replace(WORKSPACE_PREFIX, "") || "/"

export function buildReferenceModel(spec: any): { groups: ReferenceGroup[]; sections: ReferenceSection[] } {
  const declaredTags: { name: string; description?: string }[] = spec.tags ?? []
  const tagOrder = declaredTags.map((t) => t.name)
  const TAG_DESC: Record<string, string> = Object.fromEntries(declaredTags.map((t) => [t.name, t.description ?? ""]))

  const ops: { path: string; method: string; op: RawOp; tag: string; anchor: string }[] = []
  for (const [path, item] of Object.entries(spec.paths as Record<string, Record<string, RawOp>>)) {
    for (const method of Object.keys(item)) {
      const op = item[method]
      ops.push({
        path,
        method,
        op,
        tag: op.tags?.[0] ?? "Other",
        anchor: op.operationId ?? `${method}-${path}`,
      })
    }
  }

  const usedTags = [...new Set(ops.map((o) => o.tag))]
  const orderedTags = [
    ...tagOrder.filter((t) => usedTags.includes(t)),
    ...usedTags.filter((t) => !tagOrder.includes(t)).sort(),
  ]

  const groups: ReferenceGroup[] = orderedTags
    .map((tag) => ({
      tag,
      slug: tag.toLowerCase().replace(/\s+/g, "-"),
      desc: TAG_DESC[tag] || undefined,
      recipes: TAG_RECIPES[tag],
      ops: ops
        .filter((o) => o.tag === tag)
        .map((o) => ({
          path: o.path,
          method: o.method,
          op: o.op,
          anchor: o.anchor,
          run: o.op.operationId ? RUNS[o.op.operationId] : undefined,
          hint: TAG_HINT[tag] ?? "",
        })),
    }))
    .filter((g) => g.ops.length > 0)

  const sections: ReferenceSection[] = groups.flatMap((g) =>
    g.ops.map((o) => ({
      id: o.anchor,
      label: `${o.method.toUpperCase()} ${shortPath(o.path)}`,
      group: g.tag,
    }))
  )

  return { groups, sections }
}
