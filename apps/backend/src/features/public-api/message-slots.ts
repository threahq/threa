import type { Pool } from "pg"
import type { JSONContent, SharedMessageRef } from "@threahq/types"
import {
  collectSharedMessageRefs,
  hydrateSharedMessageRefsForAccessibleSet,
  type HydratedSharedMessage,
} from "../messaging"
import type { WireSharedMessageSlot, WireSlotMap } from "./routes"

type OkSlot = Extract<WireSharedMessageSlot, { state: "ok" }>

function serializePublicSlot(slot: HydratedSharedMessage): WireSharedMessageSlot {
  switch (slot.state) {
    case "ok":
      return {
        type: "sharedMessage",
        state: "ok",
        messageId: slot.messageId,
        streamId: slot.streamId,
        authorId: slot.authorId,
        authorType: slot.authorType as OkSlot["authorType"],
        ...(slot.authorName != null && { authorDisplayName: slot.authorName }),
        content: slot.contentMarkdown,
        version: slot.version,
        currentRevision: slot.currentRevision,
        range: slot.range,
        editedAt: slot.editedAt ? slot.editedAt.toISOString() : null,
        createdAt: slot.createdAt.toISOString(),
        attachments: slot.attachments,
      }
    case "deleted":
      return {
        type: "sharedMessage",
        state: "deleted",
        messageId: slot.messageId,
        deletedAt: slot.deletedAt.toISOString(),
      }
    case "missing":
      return { type: "sharedMessage", state: "missing", messageId: slot.messageId }
    case "private":
      return {
        type: "sharedMessage",
        state: "private",
        messageId: slot.messageId,
        sourceStreamKind: slot.sourceStreamKind,
        sourceVisibility: slot.sourceVisibility,
      }
    case "truncated":
      return { type: "sharedMessage", state: "truncated", messageId: slot.messageId, streamId: slot.streamId }
  }
}

export async function resolvePublicMessageSlots(
  pool: Pool,
  workspaceId: string,
  resolveAccessibleStreamIds: () => Promise<readonly string[]>,
  contentJsons: Iterable<JSONContent | null | undefined>
): Promise<WireSlotMap> {
  const refs = new Map<string, SharedMessageRef>()
  for (const contentJson of contentJsons) {
    if (contentJson) collectSharedMessageRefs(contentJson, refs)
  }
  if (refs.size === 0) return {}

  const accessibleStreamIds = await resolveAccessibleStreamIds()
  const hydrated = await hydrateSharedMessageRefsForAccessibleSet(
    pool,
    workspaceId,
    new Set(accessibleStreamIds),
    refs.values()
  )
  const slots: WireSlotMap = {}
  for (const [slotKey, slot] of Object.entries(hydrated)) {
    slots[slotKey] = serializePublicSlot(slot)
  }
  return slots
}
