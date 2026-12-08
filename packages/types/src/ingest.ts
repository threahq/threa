import { z } from "zod"

/** A source names the integration a key ingests for: a lowercase letter, then lowercase letters, digits, `_` or `-`. */
const INGEST_SOURCE = /^[a-z][a-z0-9_-]{0,31}$/

export function isIngestSource(value: string): boolean {
  return INGEST_SOURCE.test(value)
}

export const INGEST_MAX_OPS = 500

/** The largest message the first source produces. */
export const INGEST_MAX_MARKDOWN_CHARS = 40_000

/**
 * An integer the source's own clock or counter assigns: a larger value is a newer state of the same thing. Positive,
 * since ingest's own placeholders sit at 0; safe integers only, so it travels as a JSON number (µs since the epoch fit
 * until the year 2255).
 */
const version = z.number().int().positive()
/** Postgres text cannot hold NUL, and jsonb refuses a lone UTF-16 surrogate. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const LONE_SURROGATES = new RegExp(LONE_SURROGATE.source, "g")

/** Drops what ingest text refuses, NUL and lone surrogates, so a source can send any string it received. */
export function toIngestText(value: string): string {
  return value.replaceAll("\u0000", "").replace(LONE_SURROGATES, "")
}

const text = z
  .string()
  .refine((value) => !value.includes("\u0000"), "Must not contain a NUL character")
  .refine((value) => !LONE_SURROGATE.test(value), "Must not contain a lone surrogate")
const externalId = text.min(1)
/** Postgres has no year 0. */
const MIN_TIMESTAMP_MS = Date.parse("0001-01-01T00:00:00Z")
const timestamp = z
  .string()
  .datetime()
  .refine((value) => Date.parse(value) >= MIN_TIMESTAMP_MS, "Must be in year 1 or later")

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
      /** Shared with people outside the source's own organization; memory switches such a container off. */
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
  /**
   * A hidden container and its threads disappear from every read, the memos written from them included, and take no
   * new messages; nothing is deleted, and showing it again restores all of it. A container memory does not have is
   * applied without effect.
   */
  z.object({ op: z.literal("container.hidden.set"), externalId, hidden: z.boolean(), version }),
  /**
   * Terminal: deletes the container, its threads, their messages, conversations and every memo citing any of their
   * messages. Applied after a batch's deletes, so it wins over anything else the batch says about the container; a
   * container memory does not have is applied without effect. A later `container.upsert` creates a new container.
   */
  z.object({ op: z.literal("container.purge"), externalId }),
  z.object({
    op: z.literal("message.upsert"),
    externalId,
    containerExternalId: externalId,
    /** The replied-to message's externalId; null for a top-level message, a thread's own parent included. */
    threadParentExternalId: externalId.nullable(),
    authorExternalId: externalId,
    createdAt: timestamp,
    editedAt: timestamp.nullable(),
    /** The message's position in its container, unique within it; becomes the record `sequence`. */
    orderKey: z.number().int().nonnegative(),
    markdown: text.max(INGEST_MAX_MARKDOWN_CHARS),
    permalink: text.url().nullable(),
    version,
  }),
  /** Terminal: applies whatever its version, and no `message.upsert` restores the message afterwards. */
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

/** `GET /api/ingest/v1/containers/off`: the source's containers whose memory is switched off. */
export interface IngestOffContainersResponse {
  externalIds: string[]
}
