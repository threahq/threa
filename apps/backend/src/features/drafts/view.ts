import type { Draft as DraftView } from "@threahq/types"
import type { Draft } from "./repository"

export function toDraftView(row: Draft): DraftView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    scope: row.scope,
    rootStreamId: row.rootStreamId,
    contentJson: row.contentJson,
    contentMarkdown: row.contentMarkdown,
    attachmentIds: row.attachmentIds,
    command: row.command,
    contextRefs: row.contextRefs,
    ciphertext: row.ciphertext,
    envelope: row.envelope,
    e2eVersion: row.e2eVersion,
    version: row.version,
    clientUpdatedAt: row.clientUpdatedAt.toISOString(),
    stashedAt: row.stashedAt ? row.stashedAt.toISOString() : null,
    lastClientWriteId: row.lastClientWriteId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}
