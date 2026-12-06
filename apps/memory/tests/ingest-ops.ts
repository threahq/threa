import type { IngestOp } from "@threahq/types"
import { SYNTHETIC_TEAM_ID } from "./app"

type Op<K extends IngestOp["op"]> = Extract<IngestOp, { op: K }>

/** A µs timestamp in the shape a chat source versions by; `at(n)` is `n` seconds after a fixed synthetic instant. */
export const SYNTHETIC_EPOCH_US = 1_765_000_000_000_000
export const at = (seconds: number) => SYNTHETIC_EPOCH_US + seconds * 1_000_000
export const isoAt = (seconds: number) => new Date(at(seconds) / 1000).toISOString()

export function author(externalId: string, name: string, overrides: Partial<Op<"author.upsert">> = {}): IngestOp {
  return {
    op: "author.upsert",
    externalId,
    externalTeamId: SYNTHETIC_TEAM_ID,
    name,
    timezone: "Europe/Stockholm",
    locale: "en-US",
    guest: false,
    external: false,
    deactivated: false,
    version: at(0),
    ...overrides,
  }
}

export function container(
  externalId: string,
  visibility: "public" | "private",
  overrides: Partial<Op<"container.upsert">> = {}
): IngestOp {
  return {
    op: "container.upsert",
    externalId,
    kind: "channel",
    visibility,
    name: externalId,
    external: false,
    version: at(0),
    ...overrides,
  }
}

export function members(externalId: string, memberExternalIds: string[], version = at(0)): IngestOp {
  return { op: "container.members.set", externalId, memberExternalIds, version }
}

/** A message keyed `<container>:<seconds>` and versioned by its own timestamp, the way a chat source keys them. */
export function message(
  containerExternalId: string,
  seconds: number,
  authorExternalId: string,
  markdown: string,
  overrides: Partial<Op<"message.upsert">> = {}
): Op<"message.upsert"> {
  return {
    op: "message.upsert",
    externalId: `${containerExternalId}:${seconds}`,
    containerExternalId,
    threadParentExternalId: null,
    authorExternalId,
    createdAt: isoAt(seconds),
    editedAt: null,
    orderKey: at(seconds),
    markdown,
    permalink: `https://synthetic-team.slack.com/archives/${containerExternalId}/p${at(seconds)}`,
    version: at(seconds),
    ...overrides,
  }
}

/** The same message edited at `editedSeconds`: its version is the edit's timestamp. */
export function edit(original: Op<"message.upsert">, editedSeconds: number, markdown: string): Op<"message.upsert"> {
  return { ...original, markdown, editedAt: isoAt(editedSeconds), version: at(editedSeconds) }
}

export function remove(externalId: string, deletedSeconds: number): IngestOp {
  const [containerExternalId] = externalId.split(":")
  return {
    op: "message.delete",
    externalId,
    containerExternalId: containerExternalId!,
    deletedAt: isoAt(deletedSeconds),
    version: at(deletedSeconds),
  }
}
