import type { Querier } from "../../db"
import { UserPreferencesRepository } from "../user-preferences"
import { ReadStateRepository } from "./read-state-repository"
import { StreamRepository } from "./repository"
import { releaseInboxHold } from "./inbox-release"
import {
  DEFAULT_USER_PREFERENCES,
  StreamTypes,
  type InboxClearMode,
  type StreamType,
  type UpdateUserPreferencesInput,
} from "@threahq/types"

function inboxClearModeKey(streamType: StreamType | undefined): "inboxClearMode" | "asideInboxClearMode" {
  return streamType === StreamTypes.ASIDE ? "asideInboxClearMode" : "inboxClearMode"
}

export async function resolveInboxClearMode(
  db: Querier,
  workspaceId: string,
  streamId: string,
  userId: string
): Promise<InboxClearMode> {
  const stream = await StreamRepository.findById(db, workspaceId, streamId)
  const key = inboxClearModeKey(stream?.type)
  const override = await UserPreferencesRepository.findOverride(db, workspaceId, userId, key)
  return (override?.value as InboxClearMode | undefined) ?? DEFAULT_USER_PREFERENCES[key]
}

export async function releaseHoldsClearedOnRead(
  db: Querier,
  workspaceId: string,
  userId: string,
  updates: Pick<UpdateUserPreferencesInput, "inboxClearMode" | "asideInboxClearMode">
): Promise<void> {
  if (updates.inboxClearMode !== "read" && updates.asideInboxClearMode !== "read") return
  const heldIds = await ReadStateRepository.listInboxHeldStreamIds(db, workspaceId, userId)
  const held = await StreamRepository.findByIds(db, workspaceId, heldIds)
  const released = held.filter((stream) => updates[inboxClearModeKey(stream.type)] === "read")
  await releaseInboxHold(
    db,
    workspaceId,
    userId,
    released.map((stream) => stream.id)
  )
}
