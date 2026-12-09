import { useCallback, useMemo } from "react"
import { db, type CachedBoardPost, type CachedDraft, type CachedStream } from "@/db"
import { draftScopesSignature, useBoardDraftContext, useThreadAnchorContext } from "./use-board-draft-context"
import { parseBoardDraftKey, type ParsedBoardDraftKey } from "@/lib/board/draft-keys"
import { StreamTypes, type CompanionMode } from "@threahq/types"
import {
  deleteDraftScratchpadFromCache,
  useComposerLoadedFromStore,
  useDraftsFromStore,
  useDraftScratchpadsFromStore,
} from "@/stores/draft-store"
import { useWorkspaceStreams, useWorkspaceStreamsLoaded } from "@/stores/workspace-store"
import { deleteDraftById } from "@/sync/draft-sync"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { isDraftId } from "./use-draft-scratchpads"
import { purgeScopeDrafts } from "./use-draft-message"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import {
  collectSealedStreamIds,
  getStreamName,
  isHiddenStreamType,
  streamFallbackLabel,
  streamLabel,
} from "@/lib/streams"
import { draftInlineText, draftMarkdown, draftPreviewStatusLabel } from "@/lib/drafts/decryption"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { conversationOriginLabel, subtopicOriginLabel, threadOriginLabel } from "@/lib/drafts/origin-label"
import { conversationPanelHref } from "@/lib/board/panel-href"
import {
  useDecryptedDraftPreviews,
  type DraftPreview,
  type DraftPreviewInput,
  type DraftPreviewStatus,
} from "./use-decrypted-draft-previews"

export type DraftType = "scratchpad" | "channel" | "dm" | "thread"

const VALID_DRAFT_TYPES: readonly DraftType[] = ["scratchpad", "channel", "dm", "thread"] as const

function isValidDraftType(type: string): type is DraftType {
  return VALID_DRAFT_TYPES.includes(type as DraftType)
}

export interface UnifiedDraft {
  id: string
  type: DraftType
  streamId: string | null
  displayName: string
  preview: string
  contentMarkdown: string
  contentStatus: DraftPreviewStatus
  attachmentCount: number
  updatedAt: number
  href: string | null
  groupLabel: string
  isStashed: boolean
  putAway: boolean
  companionMode?: CompanionMode
}

function parseDraftMessageKey(key: string): { type: "stream" | "thread"; id: string } | null {
  if (key.startsWith("stream:")) {
    return { type: "stream", id: key.slice(7) }
  }
  if (key.startsWith("thread:")) {
    return { type: "thread", id: key.slice(7) }
  }
  return null
}

function truncatePreview(content: string, maxLength: number = 80): string {
  const trimmed = content.trim().replace(/\s+/g, " ")
  if (trimmed.length <= maxLength) return trimmed
  const truncated = trimmed.slice(0, maxLength)
  const lastSpace = truncated.lastIndexOf(" ")
  return (lastSpace > 0 ? truncated.slice(0, lastSpace) : truncated) + "…"
}

export function draftHasPayload(draft: CachedDraft): boolean {
  return draft.ciphertext != null || !isEmptyContent(draft.contentJson) || (draft.attachments?.length ?? 0) > 0
}

function draftPreviewLabel(draft: CachedDraft, previewMap: Map<string, DraftPreview>): string {
  if (draft.ciphertext == null) return truncatePreview(draftInlineText(draft.contentJson))
  const preview = previewMap.get(draft.id)
  if (!preview) return "Encrypted draft"
  if (preview.status !== "ready") return draftPreviewStatusLabel(preview.status)
  const text = truncatePreview(preview.text)
  if (text) return text
  return preview.attachmentCount > 0 ? "" : "Encrypted draft"
}

function draftAttachmentCount(draft: CachedDraft, previewMap: Map<string, DraftPreview>): number {
  if (draft.ciphertext == null) return draft.attachments?.length ?? 0
  return previewMap.get(draft.id)?.attachmentCount ?? 0
}

function draftCopySource(
  draft: CachedDraft,
  previewMap: Map<string, DraftPreview>
): { contentMarkdown: string; contentStatus: DraftPreviewStatus } {
  if (draft.ciphertext == null) return { contentMarkdown: draftMarkdown(draft.contentJson), contentStatus: "ready" }
  const preview = previewMap.get(draft.id)
  if (!preview) return { contentMarkdown: "", contentStatus: "locked" }
  return { contentMarkdown: preview.markdown, contentStatus: preview.status }
}

function resolveRootStreamId(
  parsed: { type: "stream" | "thread"; id: string },
  streamMap: Map<string, CachedStream>,
  messageToStreamMap: Map<string, { streamId: string; anchorId: string }>
): string | null {
  if (parsed.type === "thread") {
    const info = messageToStreamMap.get(parsed.id)
    if (!info) return null
    return streamMap.get(info.streamId)?.rootStreamId ?? info.streamId
  }
  return streamMap.get(parsed.id)?.rootStreamId ?? parsed.id
}

export function isStreamArchived(streamId: string | null, sealedStreamIds: ReadonlySet<string>): boolean {
  return streamId !== null && sealedStreamIds.has(streamId)
}

export function isDraftHostHidden(
  streamId: string | null,
  streamMap: Map<string, CachedStream>,
  sealedStreamIds: ReadonlySet<string>
): boolean {
  if (isStreamArchived(streamId, sealedStreamIds)) return true
  const stream = streamId ? streamMap.get(streamId) : undefined
  return stream !== undefined && isHiddenStreamType(stream)
}

function draftFilterReady(
  streamsLoaded: boolean,
  hostReads: readonly { referenced: boolean; loaded: boolean }[]
): boolean {
  if (!streamsLoaded) return false
  return hostReads.every((read) => !read.referenced || read.loaded)
}

interface ResolvedDraftLocation {
  draftType: DraftType
  streamId: string | null
  displayName: string
  href: string | null
  groupLabel: string
}

function resolveDraftLocation(
  parsed: { type: "stream" | "thread"; id: string },
  workspaceId: string,
  streamMap: Map<string, CachedStream>,
  messageToStreamMap: Map<string, { streamId: string; anchorId: string }>
): ResolvedDraftLocation {
  if (parsed.type === "thread") {
    const messageInfo = messageToStreamMap.get(parsed.id)
    const parentStream = messageInfo ? streamMap.get(messageInfo.streamId) : null
    if (parentStream) {
      const displayName = threadOriginLabel(streamLabel(parentStream, "sidebar"))
      return {
        draftType: "thread",
        streamId: parentStream.id,
        displayName,
        href: `/w/${workspaceId}/s/${parentStream.id}?draft=${parentStream.id}:${parsed.id}`,
        groupLabel: displayName,
      }
    }
    return {
      draftType: "thread",
      streamId: null,
      displayName: threadOriginLabel(null),
      href: null,
      groupLabel: threadOriginLabel(null),
    }
  }

  const stream = streamMap.get(parsed.id)
  if (stream) {
    const displayName =
      // eslint-disable-next-line threa/stream-label-owner -- an aside or system draft falls back to the channel placeholder, not its own type's; streamLabel would retitle it
      getStreamName(stream) ?? streamFallbackLabel(isValidDraftType(stream.type) ? stream.type : "channel", "sidebar")
    return {
      draftType: isValidDraftType(stream.type) ? stream.type : "channel",
      streamId: parsed.id,
      displayName,
      href: `/w/${workspaceId}/s/${parsed.id}`,
      groupLabel: displayName,
    }
  }
  return {
    draftType: "channel",
    streamId: parsed.id,
    displayName: "Message",
    href: `/w/${workspaceId}/s/${parsed.id}`,
    groupLabel: "Message",
  }
}

function streamDraftType(stream: CachedStream | undefined): DraftType {
  return stream && isValidDraftType(stream.type) ? stream.type : "channel"
}

function boardDraftHostStreamId(
  parsed: ParsedBoardDraftKey,
  boardPostMap: Map<string, CachedBoardPost>
): string | null {
  if (parsed.kind === "subtopic") return parsed.streamId
  return boardPostMap.get(parsed.conversationId)?.conversation.streamId ?? null
}

function resolveBoardDraftLocation(
  parsed: ParsedBoardDraftKey,
  workspaceId: string,
  streamMap: Map<string, CachedStream>,
  boardPostMap: Map<string, CachedBoardPost>,
  subtopicHostByMessageId: Map<string, CachedBoardPost>,
  parentPostByBranchConversationId: Map<string, CachedBoardPost>
): ResolvedDraftLocation & { supportsStashRestore: boolean } {
  const panelHref = (conversationId: string, anchorStreamId: string | null) =>
    conversationPanelHref(workspaceId, conversationId, anchorStreamId)

  if (parsed.kind === "subtopic") {
    const host = subtopicHostByMessageId.get(parsed.messageId)
    const stream = streamMap.get(parsed.streamId)
    let context = stream ? streamLabel(stream, "sidebar") : null
    if (host) context = effectiveConversationTitle(host.conversation, streamMap.get(host.conversation.streamId))
    const displayName = subtopicOriginLabel(context)
    return {
      draftType: streamDraftType(stream),
      streamId: parsed.streamId,
      displayName,
      href: host
        ? panelHref(host.id, host.conversation.streamId)
        : `/w/${workspaceId}/s/${parsed.streamId}?m=${parsed.messageId}`,
      groupLabel: displayName,
      supportsStashRestore: host !== undefined,
    }
  }

  const post = boardPostMap.get(parsed.conversationId)
  const anchorStreamId = boardDraftHostStreamId(parsed, boardPostMap)
  const stream = anchorStreamId ? streamMap.get(anchorStreamId) : undefined
  let target = stream ? streamLabel(stream, "sidebar") : null
  if (post) target = effectiveConversationTitle(post.conversation, streamMap.get(post.conversation.streamId))
  const displayName = conversationOriginLabel(target)
  const shared = { draftType: streamDraftType(stream), streamId: anchorStreamId, displayName, groupLabel: displayName }

  if (parsed.kind === "branch-reply") {
    const parent = parentPostByBranchConversationId.get(parsed.conversationId)
    if (parent) {
      return { ...shared, href: panelHref(parent.id, parent.conversation.streamId), supportsStashRestore: true }
    }
    return { ...shared, href: panelHref(parsed.conversationId, anchorStreamId), supportsStashRestore: false }
  }

  return { ...shared, href: panelHref(parsed.conversationId, anchorStreamId), supportsStashRestore: true }
}

export function streamIdsWithLoadedDraft(drafts: UnifiedDraft[]): Set<string> {
  const ids = new Set<string>()
  for (const draft of drafts) {
    if (draft.isStashed || !draft.streamId) continue
    if (draft.type === "thread" || draft.type === "scratchpad") continue
    ids.add(draft.streamId)
  }
  return ids
}

export function useThreadAnchorSignature(allDrafts: CachedDraft[]): string {
  return useMemo(
    () =>
      draftScopesSignature(
        allDrafts
          .filter((draft) => draft.scope.startsWith("thread:"))
          .map((draft) => draft.scope.slice("thread:".length))
          .filter(Boolean)
      ),
    [allDrafts]
  )
}

export function useAllDrafts(workspaceId: string) {
  const draftScratchpads = useDraftScratchpadsFromStore(workspaceId)
  const allDrafts = useDraftsFromStore(workspaceId)
  const composerLoaded = useComposerLoadedFromStore(workspaceId)
  const cachedStreams = useWorkspaceStreams(workspaceId)
  const streamsLoaded = useWorkspaceStreamsLoaded(workspaceId)
  const syncEngine = useOptionalSyncEngine()

  const loadedByScope = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const row of composerLoaded) map.set(row.scope, row.draftId)
    return map
  }, [composerLoaded])

  const loadedDraftIds = useMemo(() => {
    const ids = new Set<string>()
    for (const row of composerLoaded) if (row.draftId) ids.add(row.draftId)
    return ids
  }, [composerLoaded])

  const boardScopesSignature = useMemo(
    () => draftScopesSignature(allDrafts.map((draft) => draft.scope).filter((scope) => parseBoardDraftKey(scope))),
    [allDrafts]
  )

  const streamMap = useMemo(() => {
    const map = new Map<string, CachedStream>()
    for (const stream of cachedStreams ?? []) {
      map.set(stream.id, stream)
    }
    return map
  }, [cachedStreams])

  const archivedStreamIds = useMemo(() => collectSealedStreamIds(cachedStreams ?? []), [cachedStreams])

  const {
    boardPostMap,
    hostPostByMessageId: subtopicHostByMessageId,
    parentPostByBranchConversationId,
    loaded: boardContextLoaded,
  } = useBoardDraftContext(workspaceId, boardScopesSignature)

  const threadScopesSignature = useThreadAnchorSignature(allDrafts)
  const { streamByAnchorId: messageToStreamMap, loaded: threadContextLoaded } = useThreadAnchorContext(
    workspaceId,
    threadScopesSignature
  )

  const draftsById = useMemo(() => {
    const map = new Map<string, CachedDraft>()
    for (const draft of allDrafts) map.set(draft.id, draft)
    return map
  }, [allDrafts])

  const previewInputs = useMemo((): DraftPreviewInput[] => {
    const inputs: DraftPreviewInput[] = []
    for (const scratchpad of draftScratchpads ?? []) {
      const loadedId = loadedByScope.get(`stream:${scratchpad.id}`) ?? null
      const loadedDraft = loadedId ? draftsById.get(loadedId) : undefined
      if (loadedDraft?.ciphertext != null) inputs.push({ draft: loadedDraft, rootStreamId: scratchpad.id })
    }
    for (const draft of allDrafts) {
      if (draft.ciphertext == null) continue
      const parsed = parseDraftMessageKey(draft.scope)
      if (!parsed) continue
      if (parsed.type === "stream" && isDraftId(parsed.id)) continue
      const rootStreamId = resolveRootStreamId(parsed, streamMap, messageToStreamMap)
      if (!rootStreamId) continue
      inputs.push({ draft, rootStreamId })
    }
    return inputs
  }, [allDrafts, draftScratchpads, loadedByScope, draftsById, streamMap, messageToStreamMap])

  const previewMap = useDecryptedDraftPreviews(workspaceId, previewInputs)

  const drafts = useMemo((): UnifiedDraft[] => {
    const result: UnifiedDraft[] = []

    for (const scratchpad of draftScratchpads ?? []) {
      const scope = `stream:${scratchpad.id}`
      const loadedId = loadedByScope.get(scope) ?? null
      const loadedDraft = loadedId ? draftsById.get(loadedId) : undefined

      if (loadedDraft && draftHasPayload(loadedDraft)) {
        const displayName = streamLabel(
          { type: StreamTypes.SCRATCHPAD, displayName: scratchpad.displayName },
          "sidebar"
        )
        result.push({
          id: scratchpad.id,
          type: "scratchpad",
          streamId: scratchpad.id,
          displayName,
          preview: draftPreviewLabel(loadedDraft, previewMap),
          ...draftCopySource(loadedDraft, previewMap),
          attachmentCount: draftAttachmentCount(loadedDraft, previewMap),
          updatedAt: loadedDraft?.clientUpdatedAt ?? scratchpad.createdAt,
          href: `/w/${workspaceId}/s/${scratchpad.id}`,
          groupLabel: displayName,
          isStashed: false,
          putAway: false,
          companionMode: scratchpad.companionMode,
        })
      }
    }

    for (const draft of allDrafts) {
      const parsed = parseDraftMessageKey(draft.scope)
      const board = parsed ? null : parseBoardDraftKey(draft.scope)
      if (!parsed && !board) continue

      if (parsed && parsed.type === "stream" && isDraftId(parsed.id)) continue

      if (!draftHasPayload(draft)) continue

      const boardResolved = board
        ? resolveBoardDraftLocation(
            board,
            workspaceId,
            streamMap,
            boardPostMap,
            subtopicHostByMessageId,
            parentPostByBranchConversationId
          )
        : null
      const resolved = parsed
        ? resolveDraftLocation(parsed, workspaceId, streamMap, messageToStreamMap)
        : boardResolved!

      if (isDraftHostHidden(resolved.streamId, streamMap, archivedStreamIds)) continue

      const isStashed = !loadedDraftIds.has(draft.id)

      const supportsStashRestore = parsed !== null || boardResolved!.supportsStashRestore
      const href =
        isStashed && resolved.href && supportsStashRestore
          ? resolved.href + (resolved.href.includes("?") ? "&" : "?") + `stash=${encodeURIComponent(draft.id)}`
          : resolved.href

      result.push({
        id: draft.id,
        type: resolved.draftType,
        streamId: resolved.streamId,
        displayName: resolved.displayName,
        preview: draftPreviewLabel(draft, previewMap),
        ...draftCopySource(draft, previewMap),
        attachmentCount: draftAttachmentCount(draft, previewMap),
        updatedAt: draft.clientUpdatedAt,
        href,
        groupLabel: resolved.groupLabel,
        isStashed,
        putAway: draft.stashedAt != null,
      })
    }

    result.sort((a, b) => b.updatedAt - a.updatedAt)

    return result
  }, [
    draftScratchpads,
    allDrafts,
    draftsById,
    loadedByScope,
    loadedDraftIds,
    streamMap,
    archivedStreamIds,
    messageToStreamMap,
    boardPostMap,
    subtopicHostByMessageId,
    parentPostByBranchConversationId,
    previewMap,
    workspaceId,
  ])

  const deleteDraft = useCallback(
    async (draftId: string) => {
      const scratchpad = await db.draftScratchpads.get(draftId)
      if (scratchpad) {
        await db.draftScratchpads.delete(draftId)
        deleteDraftScratchpadFromCache(workspaceId, draftId)
        await purgeScopeDrafts(workspaceId, `stream:${draftId}`)
        syncEngine?.kickOperationQueue()
        return
      }

      await deleteDraftById(workspaceId, draftId)
      syncEngine?.kickOperationQueue()
    },
    [workspaceId, syncEngine]
  )

  const isLoading = !draftFilterReady(streamsLoaded, [
    { referenced: boardScopesSignature !== "", loaded: boardContextLoaded },
    { referenced: threadScopesSignature !== "", loaded: threadContextLoaded },
  ])

  return {
    drafts,
    draftCount: drafts.length,
    isLoading,
    deleteDraft,
  }
}

export interface DraftSummary {
  draftCount: number
  isLoading: boolean
  loadedDraftStreamIdSignature: string
}

export function useDraftSummary(workspaceId: string): DraftSummary {
  const draftScratchpads = useDraftScratchpadsFromStore(workspaceId)
  const allDrafts = useDraftsFromStore(workspaceId)
  const composerLoaded = useComposerLoadedFromStore(workspaceId)
  const cachedStreams = useWorkspaceStreams(workspaceId)
  const streamsLoaded = useWorkspaceStreamsLoaded(workspaceId)

  const loadedByScope = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const row of composerLoaded) map.set(row.scope, row.draftId)
    return map
  }, [composerLoaded])

  const draftsById = useMemo(() => {
    const map = new Map<string, CachedDraft>()
    for (const draft of allDrafts) map.set(draft.id, draft)
    return map
  }, [allDrafts])

  const streamMap = useMemo(() => {
    const map = new Map<string, CachedStream>()
    for (const stream of cachedStreams ?? []) map.set(stream.id, stream)
    return map
  }, [cachedStreams])

  const archivedStreamIds = useMemo(() => collectSealedStreamIds(cachedStreams ?? []), [cachedStreams])

  const threadScopesSignature = useThreadAnchorSignature(allDrafts)
  const { streamByAnchorId: messageToStreamMap, loaded: threadContextLoaded } = useThreadAnchorContext(
    workspaceId,
    threadScopesSignature
  )

  const boardScopesSignature = useMemo(
    () => draftScopesSignature(allDrafts.map((draft) => draft.scope).filter((scope) => parseBoardDraftKey(scope))),
    [allDrafts]
  )
  const { boardPostMap, loaded: boardContextLoaded } = useBoardDraftContext(workspaceId, boardScopesSignature)
  const isLoading = !draftFilterReady(streamsLoaded, [
    { referenced: boardScopesSignature !== "", loaded: boardContextLoaded },
    { referenced: threadScopesSignature !== "", loaded: threadContextLoaded },
  ])

  return useMemo(() => {
    let draftCount = 0
    const loadedDraftStreamIds = new Set<string>()

    for (const scratchpad of draftScratchpads ?? []) {
      const loadedId = loadedByScope.get(`stream:${scratchpad.id}`) ?? null
      const loadedDraft = loadedId ? draftsById.get(loadedId) : undefined
      if (loadedDraft && draftHasPayload(loadedDraft)) draftCount++
    }

    for (const draft of allDrafts) {
      const parsed = parseDraftMessageKey(draft.scope)
      if (!parsed) {
        const board = parseBoardDraftKey(draft.scope)
        if (!board || !draftHasPayload(draft)) continue
        if (isDraftHostHidden(boardDraftHostStreamId(board, boardPostMap), streamMap, archivedStreamIds)) continue
        draftCount++
        continue
      }
      if (parsed.type === "stream" && isDraftId(parsed.id)) continue
      if (!draftHasPayload(draft)) continue
      const hostStreamId = parsed.type === "thread" ? (messageToStreamMap.get(parsed.id)?.streamId ?? null) : parsed.id
      if (isDraftHostHidden(hostStreamId, streamMap, archivedStreamIds)) continue
      draftCount++
      if (parsed.type === "stream" && loadedByScope.get(draft.scope) === draft.id) {
        loadedDraftStreamIds.add(parsed.id)
      }
    }

    return { draftCount, isLoading, loadedDraftStreamIdSignature: [...loadedDraftStreamIds].sort().join(",") }
  }, [
    isLoading,
    draftScratchpads,
    allDrafts,
    loadedByScope,
    draftsById,
    streamMap,
    archivedStreamIds,
    messageToStreamMap,
    boardPostMap,
  ])
}
