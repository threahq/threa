import type { Querier } from "../../db"
import {
  parseSharedMessageSlotKey,
  sharedMessageSlotKey,
  type MemoEmbedSummary,
  type SharedMessageRef,
} from "@threahq/types"
import { hydrateSharedMessageRefs, type HydratedSharedMessage } from "../messaging"
import { resolveMemoSummariesByStream } from "../memos"
import { clearDeletedContent } from "./deleted-content"
import type { SyncLogEntry } from "./repository"

export async function sanitizeSyncEntries(
  db: Querier,
  params: { workspaceId: string; userId: string; entries: SyncLogEntry[] }
): Promise<SyncLogEntry[]> {
  const { workspaceId, userId, entries } = params

  await clearDeletedContent(db, workspaceId, entries)

  type SlotMapHolder = Record<string, unknown> & { slots?: Record<string, HydratedSharedMessage> }
  type MemoEmbedHolder = Record<string, unknown> & { memoEmbeds?: MemoEmbedSummary[] }

  const slotHolders: SlotMapHolder[] = []
  const shareRefs = new Map<string, SharedMessageRef>()
  const memoSites: Array<{ holder: MemoEmbedHolder; streamId: string }> = []
  const memoUpdatedEntries: Array<{ entry: SyncLogEntry; streamId: string; memoId: string }> = []

  const refForSlot = (slotKey: string, slot: HydratedSharedMessage): SharedMessageRef =>
    parseSharedMessageSlotKey(slotKey) ?? { messageId: slot.messageId, version: null, range: null }

  const collectSlotMaps = (holder: Record<string, unknown>) => {
    for (const key of ["slots", "sharedMessages"] as const) {
      const map = holder[key] as Record<string, HydratedSharedMessage> | undefined
      if (!map) continue
      for (const [slotKey, slot] of Object.entries(map)) {
        if (!slot || typeof slot.messageId !== "string") continue
        const ref = refForSlot(slotKey, slot)
        shareRefs.set(sharedMessageSlotKey(ref.messageId, ref.version, ref.range), ref)
      }
      if (Object.keys(map).length > 0) slotHolders.push(holder as SlotMapHolder)
    }
  }
  const collectMemoEmbeds = (holder: Record<string, unknown> | undefined, streamId: unknown) => {
    if (!holder || typeof streamId !== "string") return
    const embeds = (holder as MemoEmbedHolder).memoEmbeds
    if (Array.isArray(embeds) && embeds.length > 0) {
      memoSites.push({ holder: holder as MemoEmbedHolder, streamId })
    }
  }

  for (const entry of entries) {
    const p = entry.payload as Record<string, unknown>
    if (!p || typeof p !== "object") continue
    collectSlotMaps(p)
    const wrappedEvent = p.event as { payload?: Record<string, unknown> } | undefined
    collectMemoEmbeds(wrappedEvent?.payload, p.streamId)
    if (entry.eventType === "messages:moved" && Array.isArray(p.events)) {
      for (const moved of p.events as Array<{ eventType?: string; payload?: Record<string, unknown> }>) {
        collectMemoEmbeds(moved?.payload, p.destinationStreamId)
      }
    }
    if (entry.eventType === "memo:updated") {
      const summary = p.summary as MemoEmbedSummary | undefined
      if (summary && typeof p.streamId === "string") {
        memoUpdatedEntries.push({ entry, streamId: p.streamId, memoId: summary.memoId })
      }
    }
  }

  if (slotHolders.length === 0 && memoSites.length === 0 && memoUpdatedEntries.length === 0) {
    return entries
  }

  if (shareRefs.size > 0) {
    const rehydrated = await hydrateSharedMessageRefs(db, workspaceId, userId, shareRefs.values())
    for (const holder of slotHolders) {
      for (const key of ["slots", "sharedMessages"] as const) {
        const map = holder[key] as Record<string, HydratedSharedMessage> | undefined
        if (!map) continue
        for (const [slotKey, slot] of Object.entries(map)) {
          if (!slot || typeof slot.messageId !== "string") continue
          const ref = refForSlot(slotKey, slot)
          const fresh = rehydrated[sharedMessageSlotKey(ref.messageId, ref.version, ref.range)]
          if (fresh) map[slotKey] = fresh
        }
      }
    }
  }

  const dropped = new Set<SyncLogEntry>()
  const memoIdsByStreamId = new Map<string, Set<string>>()
  const addMemoIds = (streamId: string, ids: string[]) => {
    const set = memoIdsByStreamId.get(streamId) ?? new Set<string>()
    for (const id of ids) set.add(id)
    memoIdsByStreamId.set(streamId, set)
  }
  for (const site of memoSites)
    addMemoIds(
      site.streamId,
      (site.holder.memoEmbeds ?? []).map((s) => s.memoId)
    )
  for (const site of memoUpdatedEntries) addMemoIds(site.streamId, [site.memoId])

  if (memoIdsByStreamId.size > 0) {
    const summariesByStream = await resolveMemoSummariesByStream(db, workspaceId, memoIdsByStreamId)

    for (const site of memoSites) {
      const summaries = summariesByStream.get(site.streamId)
      site.holder.memoEmbeds = (site.holder.memoEmbeds ?? [])
        .map((s) => summaries?.get(s.memoId))
        .filter((s): s is MemoEmbedSummary => s !== undefined)
    }
    for (const site of memoUpdatedEntries) {
      const fresh = summariesByStream.get(site.streamId)?.get(site.memoId)
      if (!fresh) {
        dropped.add(site.entry)
      } else {
        ;(site.entry.payload as Record<string, unknown>).summary = fresh
      }
    }
  }

  return dropped.size > 0 ? entries.filter((e) => !dropped.has(e)) : entries
}
