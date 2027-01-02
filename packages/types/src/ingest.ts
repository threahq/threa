import { z } from "zod"
import { instantSchema } from "./instant"

const INGEST_SOURCE = /^[a-z][a-z0-9_-]{0,31}$/

export function isIngestSource(value: string): boolean {
  return INGEST_SOURCE.test(value)
}

export const INGEST_MAX_OPS = 500

export const INGEST_MAX_MARKDOWN_CHARS = 40_000

const version = z.number().int().positive()
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const LONE_SURROGATES = new RegExp(LONE_SURROGATE.source, "g")

export function toIngestText(value: string): string {
  return value.replaceAll("\u0000", "").replace(LONE_SURROGATES, "")
}

const text = z
  .string()
  .refine((value) => !value.includes("\u0000"), "Must not contain a NUL character")
  .refine((value) => !LONE_SURROGATE.test(value), "Must not contain a lone surrogate")
const externalId = text.min(1)
const MIN_TIMESTAMP_MS = Date.parse("0001-01-01T00:00:00Z")
const timestamp = instantSchema().refine((value) => Date.parse(value) >= MIN_TIMESTAMP_MS, "Must be in year 1 or later")

export const ingestOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("author.upsert"),
    externalId,
    externalTeamId: externalId,
    name: text,
    timezone: text.nullable(),
    locale: text.nullable(),
    guest: z.boolean(),
    external: z.boolean(),
    deactivated: z.boolean(),
    version,
  }),
  z
    .object({
      op: z.literal("container.upsert"),
      externalId,
      kind: z.enum(["channel", "dm", "group_dm"]),
      visibility: z.enum(["public", "private"]),
      name: text.nullable(),
      external: z.boolean(),
      version,
    })
    .refine((container) => container.kind !== "dm" || container.visibility === "private", {
      message: "A dm must be private",
      path: ["visibility"],
    }),
  z.object({
    op: z.literal("container.members.set"),
    externalId,
    memberExternalIds: z.array(externalId),
    version,
  }),
  z.object({ op: z.literal("container.hidden.set"), externalId, hidden: z.boolean(), version }),
  z.object({ op: z.literal("container.purge"), externalId }),
  z.object({
    op: z.literal("message.upsert"),
    externalId,
    containerExternalId: externalId,
    threadParentExternalId: externalId.nullable(),
    authorExternalId: externalId,
    createdAt: timestamp,
    editedAt: timestamp.nullable(),
    orderKey: z.number().int().nonnegative(),
    markdown: text.max(INGEST_MAX_MARKDOWN_CHARS),
    permalink: text.url().nullable(),
    version,
  }),
  z.object({
    op: z.literal("message.delete"),
    externalId,
    containerExternalId: externalId,
    deletedAt: timestamp,
    version,
  }),
  z.object({ op: z.literal("user.revoke_keys"), externalId, occurredAt: timestamp }),
  z.object({ op: z.literal("source.revoke_keys"), occurredAt: timestamp }),
])

export const ingestBatchSchema = z.object({ ops: z.array(ingestOpSchema).min(1).max(INGEST_MAX_OPS) })

export type IngestOp = z.infer<typeof ingestOpSchema>
export type IngestBatch = z.infer<typeof ingestBatchSchema>

export type IngestRejectionCode =
  | "unknown_container"
  | "unknown_author"
  | "unknown_member"
  | "order_key_conflict"
  | "placement_changed"
  | "container_off"

export type IngestOpResult =
  | { index: number; status: "applied"; recordId: string | null }
  | { index: number; status: "stale" }
  | { index: number; status: "rejected"; code: IngestRejectionCode }

export interface IngestBatchResponse {
  results: IngestOpResult[]
}

export interface IngestOffContainersResponse {
  externalIds: string[]
}
