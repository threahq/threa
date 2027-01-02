#!/usr/bin/env bun
import { z } from "zod"
import { resolve, dirname } from "path"
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "fs"
import * as prettier from "prettier"
import { PUBLIC_API_ROUTES, acceptsIdempotencyKey, errorSchema } from "../src/features/public-api/routes"
import {
  API_VERSIONS,
  CURRENT_API_VERSION,
  deriveVersionSpec,
  VERSION_CHANGES,
} from "../src/features/public-api/versions"
import type { ApiVersion, OpenApiSpec } from "../src/features/public-api/versions"
import {
  ADMIN_API_KEY_MAX_EXPIRY_DAYS,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  THREA_VERSION_HEADER,
  WORKSPACE_PERMISSIONS,
  isApiKeyAdminScope,
  isApiKeyEligibleScope,
} from "@threahq/types"

const REPO_ROOT = resolve(import.meta.dirname!, "../../..")
const OUTPUT_PATH = resolve(REPO_ROOT, "docs/public-api/openapi.json")
const CHANGELOG_PATH = resolve(REPO_ROOT, "docs/public-api/CHANGELOG.md")
const VERSIONS_DIR = resolve(REPO_ROOT, "docs/public-api/versions")
const versionSpecPath = (version: ApiVersion) => resolve(VERSIONS_DIR, `${version}.json`)
const CHECK_MODE = process.argv.includes("--check")

const EPOCH_VERSION = API_VERSIONS[0]
const EPOCH_CHANGELOG_DESCRIPTION = "Initial versioned API."

function stripDateTimePatterns(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(stripDateTimePatterns)
  if (obj !== null && typeof obj === "object") {
    const record = obj as Record<string, unknown>
    if (record.format === "date-time") {
      const { pattern: _, ...rest } = record
      return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, stripDateTimePatterns(v)]))
    }
    return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, stripDateTimePatterns(v)]))
  }
  return obj
}

function expandTypeArrays(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(expandTypeArrays)
  if (obj === null || typeof obj !== "object") return obj
  const { type, ...rest } = obj as Record<string, unknown>
  if (Array.isArray(type)) return { anyOf: type.map((name) => ({ type: name })), ...rest }
  return Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, expandTypeArrays(value)]))
}

function zodToJsonSchema(schema: z.ZodType): Record<string, unknown> {
  if (schema instanceof z.ZodVoid) {
    return {}
  }
  const raw = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>
  return expandTypeArrays(stripDateTimePatterns(raw)) as Record<string, unknown>
}

const TAG_DEFS: { name: string; description: string }[] = [
  { name: "Identity", description: "Confirm who a key belongs to and list the bots you own." },
  {
    name: "API keys",
    description: "List, create, rescope, and revoke your personal API keys, including keys an agent mints for itself",
  },
  {
    name: "Bots",
    description: "Create, edit, archive, and restore bots, and manage their keys, stream access, and incoming webhooks",
  },
  { name: "Streams", description: "List and inspect accessible streams" },
  { name: "Messages", description: "Read, send, update, and delete messages" },
  {
    name: "Conversations",
    description:
      "Browse first-class conversations — topic-level groupings of messages under a root stream and its threads",
  },
  { name: "Memos", description: "Search preserved workspace knowledge and inspect memo provenance" },
  { name: "Attachments", description: "Search attachments, inspect extracted content, and fetch download URLs" },
  { name: "Users", description: "List workspace users" },
  {
    name: "Members",
    description: "Invite people by email or link, manage invitations, change members' roles, and remove members",
  },
  { name: "Emoji", description: "List the native and custom emoji a workspace offers" },
  { name: "Audit", description: "Read the workspace access log: what users, keys, and agents did" },
  { name: "Labels", description: "List, create, edit, archive, join, and apply workspace labels" },
  { name: "Models", description: "See which AI models the workspace offers, what they cost, and which it can use" },
  {
    name: "Integrations",
    description: "See, connect, sync, and disconnect the workspace's GitHub and Linear integrations",
  },
  { name: "Docs", description: "List, read, create, edit, comment on, and move the docs hosted by a stream" },
  {
    name: "Bot runtimes",
    description: "Register a runtime and keep its presence alive so it can be assigned work.",
  },
  {
    name: "Bot invocations",
    description: "Claim, renew, step through, complete, or fail the work a bot is summoned to do.",
  },
  {
    name: "Delegations",
    description:
      "Inspect delegated work, claim accepted tasks, report progress or renew the lease, then complete, fail, or release the claim.",
  },
  {
    name: "Decisions",
    description:
      "Ask the stream for a call the runtime cannot make on its own, withdraw the question, or read the answer a member gave.",
  },
  {
    name: "Approvals",
    description:
      "Wait for the key's owner to approve a dangerous call in Threa, then collect the one-time token that lets the call run.",
  },
]

function buildTags() {
  const used = new Set<string>()
  for (const route of PUBLIC_API_ROUTES) for (const tag of route.tags ?? []) used.add(tag)
  const undescribed = [...used].filter((tag) => !TAG_DEFS.some((d) => d.name === tag))
  if (undescribed.length > 0) {
    throw new Error(
      `Public API routes declare tags with no description (add them to TAG_DEFS in generate-api-docs.ts): ${undescribed.join(", ")}`
    )
  }
  return TAG_DEFS.filter((d) => used.has(d.name))
}

function buildSpec() {
  const paths: Record<string, Record<string, unknown>> = {}

  for (const route of PUBLIC_API_ROUTES) {
    const pathKey = route.path
    if (!paths[pathKey]) paths[pathKey] = {}

    const operation: Record<string, unknown> = {
      operationId: route.operationId,
      summary: route.summary,
      tags: route.tags,
    }

    if (route.description) {
      operation.description = route.description
    }

    operation.security = [{ apiKey: route.scopes }]

    const parameters: unknown[] = [{ $ref: "#/components/parameters/ThreaVersion" }]
    if (acceptsIdempotencyKey(route)) parameters.push({ $ref: "#/components/parameters/IdempotencyKey" })

    if (route.parameters) {
      for (const p of route.parameters) {
        parameters.push({
          name: p.name,
          in: p.in,
          required: p.required,
          schema: p.schema,
          description: p.description,
        })
      }
    }

    if (route.requestSchema && route.requestIn === "query") {
      const jsonSchema = zodToJsonSchema(route.requestSchema)
      const props = (jsonSchema as any).properties ?? {}
      const required = new Set((jsonSchema as any).required ?? [])

      for (const [name, propSchema] of Object.entries(props)) {
        parameters.push({
          name,
          in: "query",
          required: required.has(name) && (propSchema as { default?: unknown }).default === undefined,
          schema: propSchema,
        })
      }
    }

    if (parameters.length > 0) {
      operation.parameters = parameters
    }

    if (route.requestSchema && route.requestIn === "body") {
      operation.requestBody = {
        required: true,
        content: {
          "application/json": {
            schema: zodToJsonSchema(route.requestSchema),
          },
        },
      }
    }

    if (route.requestIn === "multipart") {
      operation.requestBody = {
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: "object",
              required: ["file"],
              properties: {
                file: { type: "string", format: "binary" },
              },
            },
          },
        },
      }
    }

    const successStatus = String(route.successStatus ?? 200)
    const responses: Record<string, unknown> = {}

    if (successStatus === "204") {
      responses["204"] = { description: "No content" }
    } else if (route.responseContentType) {
      responses[successStatus] = {
        description: "Successful response",
        content: { [route.responseContentType]: { schema: { type: "string", format: "binary" } } },
      }
    } else {
      const responseJsonSchema = zodToJsonSchema(route.responseSchema)
      responses[successStatus] = {
        description: "Successful response",
        content: {
          "application/json": {
            schema: responseJsonSchema,
          },
        },
      }
    }

    const errorJsonSchema = zodToJsonSchema(errorSchema)
    responses["400"] = {
      description: "Validation error",
      content: { "application/json": { schema: errorJsonSchema } },
    }
    responses["401"] = { description: "Missing or invalid API key" }
    responses["403"] = { description: "Insufficient permissions or inaccessible resource" }

    if (route.canReturn404) {
      responses["404"] = { description: "Resource not found" }
    }

    if (route.canReturn409) {
      responses["409"] = {
        description: "Conflict: the resource is not in the state the operation requires",
        content: { "application/json": { schema: errorJsonSchema } },
      }
    }

    operation.responses = responses

    paths[pathKey][route.method] = operation
  }

  return {
    openapi: "3.0.3",
    info: {
      title: "Threa Public API",
      version: CURRENT_API_VERSION,
      description: [
        "The Threa Public API lets you programmatically read and write messages, list streams, and search messages, memos, and attachments.",
        "",
        "## Authentication",
        "",
        "All requests require a Bearer token in the `Authorization` header:",
        "",
        "```",
        "Authorization: Bearer threa_uk_your_api_key_here",
        "```",
        "",
        "Keys use two prefixes. A **personal access key** (`threa_uk_…`) carries a member's own",
        "identity and access; any member creates one in the Threa app under **Settings > API keys**.",
        "A **bot key** (`threa_bk_…`) belongs to a bot with its own identity in the workspace",
        "(a personal bot or a shared workspace bot) and is minted from the bot's settings",
        "(personal bots by their owner, shared bots by an admin).",
        "Each key is scoped to a workspace and granted specific permissions (scopes).",
        "",
        "Human-readable docs: https://threa.io/developers (agent-friendly mirror: https://threa.io/llms.txt).",
        "",
        "## Scopes",
        "",
        "API keys are granted specific scopes that control access:",
        "",
        ...WORKSPACE_PERMISSIONS.filter((p) => isApiKeyEligibleScope("user", p.slug)).map(
          (p) => `- \`${p.slug}\`: ${p.description}${isApiKeyAdminScope(p.slug) ? " (personal access keys only)" : ""}`
        ),
        "",
        "Admin scopes are only grantable to personal access keys, grant nothing unless the key's user holds",
        `that power, and require the key to expire within ${ADMIN_API_KEY_MAX_EXPIRY_DAYS} days.`,
        "",
        "## Rate Limits",
        "",
        "Requests are rate-limited per workspace and per API key. Rate limit headers are included in responses.",
        "",
        "## Pagination",
        "",
        "List endpoints return paginated results with `hasMore` and `cursor` fields.",
        "Pass the `cursor` value as the `after` query parameter to fetch the next page.",
      ].join("\n"),
    },
    servers: [
      {
        url: "https://app.threa.io",
        description: "Production",
      },
    ],
    security: [{ apiKey: [] }],
    paths,
    components: {
      parameters: {
        ThreaVersion: {
          name: THREA_VERSION_HEADER,
          in: "header",
          required: false,
          schema: { type: "string", enum: [...API_VERSIONS] },
          description: [
            "Selects the dated API version for this request. Each API key is pinned to a",
            "version when it is minted, and that pin applies when the header is absent. Send",
            "this header to override the pin per request (a valid header always wins). The",
            "value must be an exact member of the enum; an unknown or malformed value returns",
            "400 with code INVALID_API_VERSION and the known versions in the error. Every",
            "response that resolved a version echoes it in a Threa-Version response header.",
          ].join(" "),
        },
        IdempotencyKey: {
          name: IDEMPOTENCY_KEY_HEADER,
          in: "header",
          required: false,
          schema: { type: "string", minLength: 1, maxLength: 255 },
          description: [
            "Makes a retried write safe: send a fresh random value (a UUID) with each new request, and the same value",
            "when you retry it. 1 to 255 printable ASCII characters; anything else returns 400",
            "`INVALID_IDEMPOTENCY_KEY`. For 24 hours, a request with the same key and the same method, path, query and body",
            `returns the first response again, marked with an \`${IDEMPOTENT_REPLAYED_HEADER}: true\` header, instead`,
            "of running twice. The same key with a different request returns 422 `IDEMPOTENCY_KEY_REUSED`; the same key",
            "while the first request is still running returns 409 `IDEMPOTENCY_KEY_IN_PROGRESS`, which you retry. Keys",
            "are scoped to the calling key or session, so different callers never collide. 5xx, 429 and 403",
            "`APPROVAL_REQUIRED` or `APPROVAL_INVALID` responses are not kept: retrying with the same key runs the",
            "request again, which is how an approved call is retried with its `Threa-Approval` token. A kept response",
            "that carried a one-time secret (a new key's token, a webhook secret) is returned again on replay, and is",
            "stored encrypted with your credential and this key, so only the same caller sending the same key can",
            "read it back.",
          ].join(" "),
        },
      },
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          description:
            "Personal access key (`threa_uk_…`, created in Settings > API keys) or bot key (`threa_bk_…`, minted from a bot's settings).",
        },
      },
    },
    tags: buildTags(),
  }
}

function buildChangelog(): string {
  const entries = [...VERSION_CHANGES]
    .sort((a, b) => (a.version < b.version ? 1 : -1))
    .map((change) => {
      const ops = [...change.operations].sort()
      const affected = ops.length > 0 ? `\n\nAffected operations: ${ops.join(", ")}` : ""
      return `## ${change.version}\n\n${change.description}${affected}`
    })
  entries.push(`## ${EPOCH_VERSION}\n\n${EPOCH_CHANGELOG_DESCRIPTION}`)
  return [
    "# Threa Public API changelog",
    "",
    "Generated from the version-change modules. Do not edit by hand.",
    "",
    entries.join("\n\n"),
    "",
  ].join("\n")
}

const canonical = buildSpec()
const prettierConfig = await prettier.resolveConfig(OUTPUT_PATH)

const formatJson = (spec: OpenApiSpec, filepath: string) =>
  prettier.format(JSON.stringify(spec), { ...prettierConfig, filepath })

const changelog = await prettier.format(buildChangelog(), {
  ...prettierConfig,
  filepath: CHANGELOG_PATH,
})

const outputs = [
  { path: OUTPUT_PATH, contents: await formatJson(canonical, OUTPUT_PATH), label: "OpenAPI spec" },
  { path: CHANGELOG_PATH, contents: changelog, label: "changelog" },
]
for (const version of API_VERSIONS) {
  const path = versionSpecPath(version)
  outputs.push({
    path,
    contents: await formatJson(deriveVersionSpec(canonical, version), path),
    label: `OpenAPI spec (${version})`,
  })
}

const expectedVersionFiles = new Set(API_VERSIONS.map((v) => `${v}.json`))
const orphanVersionFiles = existsSync(VERSIONS_DIR)
  ? readdirSync(VERSIONS_DIR).filter((f) => f.endsWith(".json") && !expectedVersionFiles.has(f))
  : []

if (CHECK_MODE) {
  if (orphanVersionFiles.length > 0) {
    console.error(
      `Stale per-version spec(s) in ${VERSIONS_DIR} not in API_VERSIONS: ${orphanVersionFiles.join(", ")}. ` +
        `Run: bun apps/backend/scripts/generate-api-docs.ts`
    )
    process.exit(1)
  }
  for (const { path, contents, label } of outputs) {
    if (!existsSync(path)) {
      console.error(`${label} not found at ${path}. Run: bun apps/backend/scripts/generate-api-docs.ts`)
      process.exit(1)
    }
    if (readFileSync(path, "utf-8") !== contents) {
      console.error(`${label} is out of date. Run: bun apps/backend/scripts/generate-api-docs.ts`)
      process.exit(1)
    }
  }
  console.log("OpenAPI spec, per-version specs, and changelog are up to date.")
  process.exit(0)
}

if (orphanVersionFiles.length > 0) {
  console.warn(
    `Warning: ${orphanVersionFiles.join(", ")} in ${VERSIONS_DIR} no longer match API_VERSIONS; remove them by hand.`
  )
}
for (const { path, contents, label } of outputs) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  console.log(`Wrote ${label} to ${path}`)
}
