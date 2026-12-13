import type { QueryClient } from "@tanstack/react-query"
import { sequenceToNum, type CachedEvent, type PendingStreamCreation, type ThreaDatabase } from "@/db"
import type { AccountWorkFence } from "./account-fence"
import { emitDraftPromoted, getPromotedStreamId } from "@/lib/draft-promotions"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"
import { setParentThreadId } from "./stream-sync"
import { deleteDraftScratchpadFromCache } from "@/stores/draft-store"
import { rescopeScopeDrafts } from "@/hooks/use-draft-message"
import { draftAgentCreation } from "@/hooks/use-draft-scratchpads"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { StreamTypes, draftStreamScope, draftThreadScope } from "@threahq/types"
import type { CreateStreamInput, Stream, StreamWithPreview } from "@threahq/types"

export interface DraftPromotionServices {
  streamService: { create: (workspaceId: string, data: CreateStreamInput) => Promise<Stream> }
  syncEngine: { subscribeStream: (id: string) => Promise<void>; kickOperationQueue: () => void }
  queryClient: QueryClient
}

export interface DraftPromotionRequest {
  workspaceId: string
  draftStreamId: string
  draftId?: string
  creation: PendingStreamCreation
  promotedStreamId?: string
  optimisticEventId: string
  recordPromotion: (realStreamId: string) => Promise<unknown>
}

const creationsInFlight = new Map<string, Promise<Stream>>()

async function moveOptimisticEvent(
  database: ThreaDatabase,
  workspaceId: string,
  eventId: string,
  realStreamId: string
): Promise<CachedEvent | undefined> {
  const optimisticEvent = await database.events.get([workspaceId, eventId])
  const movedEvent = optimisticEvent
    ? { ...optimisticEvent, streamId: realStreamId, _sequenceNum: sequenceToNum(optimisticEvent.sequence) }
    : undefined
  if (movedEvent) await database.events.put(movedEvent)
  return movedEvent
}

async function createDraftStream(
  request: DraftPromotionRequest,
  streamService: DraftPromotionServices["streamService"],
  database: ThreaDatabase
): Promise<Stream> {
  const { creation, draftId } = request
  const draft =
    creation.type === StreamTypes.SCRATCHPAD && draftId ? await database.draftScratchpads.get(draftId) : undefined
  const agent = draft ? draftAgentCreation(draft) : creation
  const newStream = await streamService.create(request.workspaceId, {
    type: creation.type,
    displayName: creation.displayName,
    companionMode: agent.companionMode,
    companionPersonaId: agent.companionPersonaId,
    agentBotId: agent.agentBotId,
    agentModel: agent.agentModel,
    parentStreamId: creation.parentStreamId,
    parentAnchorId: creation.parentAnchorId ?? creation.parentMessageId,
    allowedToolCategories: creation.allowedToolCategories,
    ...(creation.type === StreamTypes.SCRATCHPAD && draftId ? { draftId } : {}),
  })

  await request.recordPromotion(newStream.id)
  await database.streams.put({
    ...newStream,
    lastMessagePreview: null,
    _cachedAt: Date.now(),
  })
  return newStream
}

export async function promoteDraft(
  request: DraftPromotionRequest,
  services: DraftPromotionServices,
  database: ThreaDatabase,
  fence: AccountWorkFence
): Promise<string | null> {
  const { workspaceId, draftStreamId, creation, draftId } = request
  const key = workspaceScopedKey(workspaceId, draftStreamId)

  if (!request.promotedStreamId) {
    const inFlight = creationsInFlight.get(key)
    const joined = getPromotedStreamId(workspaceId, draftStreamId) ?? (inFlight ? (await inFlight).id : null)
    if (joined) {
      await request.recordPromotion(joined)
      if (fence.isRetired()) return null
      await moveOptimisticEvent(database, workspaceId, request.optimisticEventId, joined)
      return fence.isRetired() ? null : joined
    }
  }

  const creating = request.promotedStreamId ? null : createDraftStream(request, services.streamService, database)
  if (creating) creationsInFlight.set(key, creating)
  try {
    const createdStream = creating ? await creating : undefined
    const realStreamId = createdStream?.id ?? request.promotedStreamId!

    if (fence.isRetired()) return null

    if (createdStream) {
      services.queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: any) => {
        if (!old) return old
        const streamExists = old.streams?.some((s: { id: string }) => s.id === realStreamId)
        if (streamExists) return old
        const optimisticBootstrapStream: StreamWithPreview = {
          ...createdStream,
          lastMessagePreview: null,
        }
        return {
          ...old,
          streams: [...(old.streams ?? []), optimisticBootstrapStream],
        }
      })
    }

    const movedEvent = await moveOptimisticEvent(database, workspaceId, request.optimisticEventId, realStreamId)
    if (fence.isRetired()) return null

    void services.syncEngine.subscribeStream(realStreamId)

    emitDraftPromoted({
      draftId: draftStreamId,
      realStreamId,
      workspaceId,
      events: movedEvent ? [movedEvent] : [],
      stream: createdStream,
    })

    const anchorId = creation.parentAnchorId ?? creation.parentMessageId
    if (creation.type === StreamTypes.THREAD && creation.parentStreamId && anchorId) {
      await setParentThreadId(workspaceId, creation.parentStreamId, anchorId, realStreamId, database)
      if (fence.isRetired()) return null
    }

    if (draftId) {
      await database.transaction("rw", database.draftScratchpads, database.streams, async () => {
        await database.draftScratchpads.delete(draftId)
        if (draftStreamId !== realStreamId) {
          await database.streams.delete([workspaceId, draftStreamId])
        }
      })
      if (fence.isRetired()) return null
      deleteDraftScratchpadFromCache(workspaceId, draftId)
      const fromScope =
        creation.type === StreamTypes.THREAD && anchorId ? draftThreadScope(anchorId) : draftStreamScope(draftId)
      await rescopeScopeDrafts(workspaceId, fromScope, draftStreamScope(realStreamId), database)
      if (fence.isRetired()) return null
      services.syncEngine.kickOperationQueue()
    }

    return realStreamId
  } finally {
    if (creating && creationsInFlight.get(key) === creating) creationsInFlight.delete(key)
  }
}
