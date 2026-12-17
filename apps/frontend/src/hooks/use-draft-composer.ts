import { useState, useCallback, useEffect, useRef, useSyncExternalStore, type ChangeEvent, type RefObject } from "react"
import { replaceEqualDeep } from "@tanstack/react-query"
import { useDraftMessage } from "./use-draft-message"
import { useShared } from "@/lib/structural-sharing"
import { useAttachments, type PendingAttachment, type UploadResult } from "./use-attachments"
import type { JSONContent } from "@threahq/types"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import type { DraftContextRef } from "@/lib/context-bag/types"
import { generateLocalDraftId, type CachedDraft, type DraftAttachment } from "@/db"
import { resolveMigratedDraftId, wasDraftResolvedLocally } from "@/sync/draft-resolution-guard"

const mountedComposersByScope = new Map<string, string[]>()
const composerRegistryListeners = new Set<() => void>()

function mountedComposerCount(key: string): number {
  return mountedComposersByScope.get(key)?.length ?? 0
}

function registerComposer(key: string, token: string): () => void {
  const tokens = mountedComposersByScope.get(key)
  if (tokens) tokens.push(token)
  else mountedComposersByScope.set(key, [token])
  for (const notify of composerRegistryListeners) notify()
  return () => {
    const live = mountedComposersByScope.get(key)
    if (!live) return
    const at = live.indexOf(token)
    if (at >= 0) live.splice(at, 1)
    if (live.length === 0) mountedComposersByScope.delete(key)
    for (const notify of composerRegistryListeners) notify()
  }
}

function subscribeComposerRegistry(listener: () => void): () => void {
  composerRegistryListeners.add(listener)
  return () => composerRegistryListeners.delete(listener)
}

export function useMountedComposerCount(workspaceId: string, scope: string | null): number {
  const key = scope ? `${workspaceId} ${scope}` : ""
  return useSyncExternalStore(
    subscribeComposerRegistry,
    useCallback(() => (key ? mountedComposerCount(key) : 0), [key])
  )
}

const mountedScopeSetCache = new Map<string, ReadonlySet<string>>()
composerRegistryListeners.add(() => mountedScopeSetCache.clear())

export function useMountedComposerScopes(workspaceId: string): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeComposerRegistry,
    useCallback(() => {
      let set = mountedScopeSetCache.get(workspaceId)
      if (!set) {
        const prefix = `${workspaceId} `
        const built = new Set<string>()
        for (const key of mountedComposersByScope.keys()) {
          if (key.startsWith(prefix)) built.add(key.slice(prefix.length))
        }
        set = built
        mountedScopeSetCache.set(workspaceId, set)
      }
      return set
    }, [workspaceId])
  )
}

function useIsStashClaimant(scopeRegistryKey: string, token: string): boolean {
  return useSyncExternalStore(
    subscribeComposerRegistry,
    () => mountedComposersByScope.get(scopeRegistryKey)?.[0] === token
  )
}

let composerTokenSeq = 0

function persistableAttachments(
  pending: PendingAttachment[],
  sendingIds: ReadonlySet<string> | undefined
): DraftAttachment[] {
  return pending
    .filter((a) => a.status !== "error" && !a.id.startsWith("temp_") && !sendingIds?.has(a.id))
    .map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, sizeBytes: a.sizeBytes }))
}

export interface UseDraftComposerOptions {
  workspaceId: string
  draftKey: string
  scopeId: string
  initialContent?: JSONContent
  e2eStreamId?: string | null
  sendingAttachmentIds?: ReadonlySet<string>
}

export function hasDocContent(doc: JSONContent | undefined): boolean {
  if (!doc?.content) return false
  return doc.content.some((node) => {
    if (node.type === "paragraph") {
      return node.content && node.content.length > 0
    }
    return true
  })
}

export function unsentAheadOfTyped(unsent: JSONContent[], typed: JSONContent): JSONContent {
  const parts = hasDocContent(typed) ? [...unsent, typed] : unsent
  return { type: "doc", content: parts.flatMap((doc) => doc.content ?? []) }
}

export interface DraftComposerState {
  content: JSONContent
  setContent: (content: JSONContent) => void
  handleContentChange: (newContent: JSONContent) => void
  restoreUnsent: (unsent: JSONContent[]) => JSONContent

  pendingAttachments: PendingAttachment[]
  getPendingAttachmentsSnapshot: () => PendingAttachment[]
  uploadedIds: string[]
  isUploading: boolean
  hasFailed: boolean
  fileInputRef: RefObject<HTMLInputElement | null>
  handleFileSelect: (e: ChangeEvent<HTMLInputElement>) => void
  handleRemoveAttachment: (id: string) => void
  handleCancelAttachmentUpload: (id: string) => void
  uploadFile: (file: File) => Promise<UploadResult>
  imageCount: number

  contextRefs: DraftContextRef[]

  canSend: boolean
  isSendable: boolean
  isSending: boolean
  setIsSending: (sending: boolean) => void

  flushDraft: (options?: { keepEmpty?: boolean; contentJson?: JSONContent }) => Promise<void>
  flushDraftWithResult: (options?: { keepEmpty?: boolean; contentJson?: JSONContent }) => Promise<boolean>
  markNeedsRehydrate: () => void

  clearDraft: () => Promise<void>
  resolveDraft: (sentSnapshot?: { content: JSONContent; attachmentIds: string[] }) => Promise<void>
  clearAttachments: () => void
  adoptAttachments: (attachments: DraftAttachment[]) => void
  releaseAttachments: (attachmentIds: readonly string[]) => void

  isLoaded: boolean
  isDecrypting: boolean
  decryptFailed: boolean
  isStashClaimant: boolean
}

export function useDraftComposer({
  workspaceId,
  draftKey,
  scopeId,
  initialContent = EMPTY_DOC,
  e2eStreamId,
  sendingAttachmentIds,
}: UseDraftComposerOptions): DraftComposerState {
  const contentDraftIdRef = useRef<string | null>(null)

  const {
    isLoaded: isDraftLoaded,
    isDecrypting,
    decryptFailed,
    loadedDraftId,
    contentDraftScope,
    contentJson: savedDraft,
    attachments: savedAttachments,
    contextRefs: loadedContextRefs,
    saveDraft,
    saveDraftDebounced,
    cancelPendingSave,
    addAttachment: addDraftAttachment,
    removeAttachment: removeDraftAttachment,
    clearDraft,
    resolveDraft: resolveLoadedDraft,
  } = useDraftMessage(workspaceId, draftKey, e2eStreamId, contentDraftIdRef)

  const savedContextRefs = useShared(loadedContextRefs, replaceEqualDeep)

  const {
    pendingAttachments,
    getPendingAttachmentsSnapshot,
    fileInputRef,
    handleFileSelect,
    uploadFile,
    removeAttachment,
    cancelUpload,
    uploadedIds,
    isUploading,
    isReserving,
    hasFailed,
    clear: clearAttachments,
    forget: forgetAttachments,
    restore: restoreAttachments,
    imageCount,
  } = useAttachments(workspaceId, { e2eEnabled: !!e2eStreamId })

  const [content, setContentState] = useState<JSONContent>(initialContent)
  const [isSending, setIsSending] = useState(false)
  const hasInitialized = useRef(false)
  const userEngagedRef = useRef(false)
  const awaitingRehydrateRef = useRef(false)
  const prevSavedAvailableRef = useRef(false)
  const prevLoadedIdRef = useRef<string | null>(null)
  const prevScopeIdRef = useRef<string | null>(null)
  const suspendAttachmentPersistence = useRef(false)
  const staleAttachmentIdsRef = useRef<Set<string>>(new Set())
  const restoredAttachmentIdsRef = useRef<Set<string>>(new Set())
  const pendingAttachmentsRef = useRef(pendingAttachments)
  pendingAttachmentsRef.current = pendingAttachments
  const contentRef = useRef(content)
  contentRef.current = content
  const setContent = useCallback((next: JSONContent) => {
    contentRef.current = next
    setContentState(next)
  }, [])
  const savedAttachmentsRef = useRef(savedAttachments)
  savedAttachmentsRef.current = savedAttachments

  const ownResolvedDraftIdsRef = useRef(new Set<string>())

  const resolveDraft = useCallback(
    async (sentSnapshot?: { content: JSONContent; attachmentIds: string[] }) => {
      if (sentSnapshot) forgetAttachments(sentSnapshot.attachmentIds)
      await resolveLoadedDraft(sentSnapshot ? (draftId) => ownResolvedDraftIdsRef.current.add(draftId) : undefined)

      if (!sentSnapshot) return
      const sentIds = new Set(sentSnapshot.attachmentIds)
      const currentContent = contentRef.current
      const currentAttachments = persistableAttachments(getPendingAttachmentsSnapshot(), sendingAttachmentIds).filter(
        (attachment) => !sentIds.has(attachment.id)
      )
      if (currentContent === sentSnapshot.content && currentAttachments.length === 0) return
      if (!hasDocContent(currentContent) && currentAttachments.length === 0) return
      contentDraftIdRef.current = null
      const saved = await saveDraft(currentContent, currentAttachments)
      if (!saved) throw new Error("New draft content could not be persisted")
    },
    [resolveLoadedDraft, saveDraft, getPendingAttachmentsSnapshot, forgetAttachments, sendingAttachmentIds]
  )

  const scopeRegistryKey = `${workspaceId} ${draftKey}`
  const composerTokenRef = useRef<string | null>(null)
  if (composerTokenRef.current === null) composerTokenRef.current = `composer_${++composerTokenSeq}`
  const composerToken = composerTokenRef.current
  useEffect(() => registerComposer(scopeRegistryKey, composerToken), [scopeRegistryKey, composerToken])
  const isStashClaimant = useIsStashClaimant(scopeRegistryKey, composerToken)

  const flushDraftWithResult = useCallback(
    async (options?: { keepEmpty?: boolean; contentJson?: JSONContent }) => {
      const contentJson = options?.contentJson ?? contentRef.current
      const attachments = persistableAttachments(getPendingAttachmentsSnapshot(), sendingAttachmentIds)
      if (options?.keepEmpty) {
        return (await saveDraft(contentJson, attachments, undefined, { keepEmpty: true })) !== null
      }
      if (hasDocContent(contentJson)) return (await saveDraft(contentJson)) !== null
      if (attachments.length > 0) return (await saveDraft(contentJson, attachments)) !== null
      return true
    },
    [getPendingAttachmentsSnapshot, saveDraft, sendingAttachmentIds]
  )
  const flushDraft = useCallback(
    async (options?: { keepEmpty?: boolean; contentJson?: JSONContent }) => {
      await flushDraftWithResult(options)
    },
    [flushDraftWithResult]
  )

  const resetForReinit = useCallback(() => {
    hasInitialized.current = false
    userEngagedRef.current = false
    awaitingRehydrateRef.current = true
    suspendAttachmentPersistence.current = true
    staleAttachmentIdsRef.current = new Set(
      pendingAttachmentsRef.current.filter((a) => a.status === "uploaded" && !a.id.startsWith("temp_")).map((a) => a.id)
    )
    restoredAttachmentIdsRef.current = new Set()
    setContent(initialContent)
    clearAttachments()
  }, [clearAttachments, initialContent])

  useEffect(() => {
    const isScopeChange = prevScopeIdRef.current !== null && prevScopeIdRef.current !== scopeId

    const followsSameDraft = loadedDraftId !== null && contentDraftIdRef.current === loadedDraftId
    if (isScopeChange && !followsSameDraft) resetForReinit()

    if (prevScopeIdRef.current !== scopeId) {
      prevScopeIdRef.current = scopeId
    }

    if (!isDraftLoaded) {
      return
    }

    if (!hasInitialized.current) {
      if (hasDocContent(savedDraft) && !userEngagedRef.current) {
        setContent(savedDraft)
      }
      if (savedAttachments.length > 0) {
        restoreAttachments(savedAttachments)
      }
      restoredAttachmentIdsRef.current = new Set(savedAttachments.map((attachment: { id: string }) => attachment.id))
      contentDraftIdRef.current = loadedDraftId ?? null
      hasInitialized.current = true
    }
  }, [scopeId, isDraftLoaded, savedDraft, savedAttachments, restoreAttachments, resetForReinit, loadedDraftId])

  const hydrateAttachments = useCallback(() => {
    const attachments = savedAttachmentsRef.current
    if (attachments.length === 0) return
    restoredAttachmentIdsRef.current = new Set(attachments.map((a) => a.id))
    restoreAttachments(attachments)
  }, [restoreAttachments])

  const savedAttachmentIds = savedAttachments.map((a) => a.id).join(",")
  useEffect(() => {
    const savedBodyAvailable = hasDocContent(savedDraft)
    const savedAvailable = savedBodyAvailable || savedAttachmentsRef.current.length > 0
    const becameAvailable = savedAvailable && !prevSavedAvailableRef.current
    prevSavedAvailableRef.current = savedAvailable
    if (!isDraftLoaded || userEngagedRef.current || !savedAvailable) return
    if (awaitingRehydrateRef.current) {
      if (savedBodyAvailable) setContent(savedDraft)
      hydrateAttachments()
      contentDraftIdRef.current = loadedDraftId ?? null
      awaitingRehydrateRef.current = false
      return
    }
    if (becameAvailable && !hasDocContent(content)) {
      if (savedBodyAvailable) setContent(savedDraft)
      hydrateAttachments()
      contentDraftIdRef.current = loadedDraftId ?? null
    }
  }, [isDraftLoaded, savedDraft, savedAttachmentIds, content, hydrateAttachments, loadedDraftId])

  const handlePointerTransition = useCallback(
    (prev: string | null, next: string | null): Promise<void> | null => {
      if (!next) {
        if (!prev) return null
        const ownResolved = ownResolvedDraftIdsRef.current
        const isOwnSendTeardown = ownResolved.delete(prev) || ownResolved.delete(resolveMigratedDraftId(prev))
        if (contentDraftScope && contentDraftScope !== draftKey) return null
        if (userEngagedRef.current && hasDocContent(contentRef.current)) {
          if (mountedComposerCount(scopeRegistryKey) > 1 && wasDraftResolvedLocally(prev)) {
            contentDraftIdRef.current = null
            return saveDraft(
              contentRef.current,
              persistableAttachments(getPendingAttachmentsSnapshot(), sendingAttachmentIds)
            ).then(
              () => undefined,
              (err) => {
                console.error("Failed to persist draft rescued from a resolved row", err)
              }
            )
          }
          return null
        }
        userEngagedRef.current = false
        contentDraftIdRef.current = null
        if (hasDocContent(contentRef.current)) setContent(initialContent)
        if (!isOwnSendTeardown) clearAttachments()
        return null
      }
      if (contentDraftIdRef.current === next) return null
      if (prev && resolveMigratedDraftId(prev) === next) {
        contentDraftIdRef.current = next
        return null
      }
      if (!userEngagedRef.current) {
        if (prev) resetForReinit()
        contentDraftIdRef.current = next
        return null
      }
      if (!hasDocContent(contentRef.current)) {
        cancelPendingSave()
        resetForReinit()
        contentDraftIdRef.current = next
        return null
      }
      const owner = contentDraftIdRef.current
      return saveDraft(
        contentRef.current,
        persistableAttachments(getPendingAttachmentsSnapshot(), sendingAttachmentIds),
        owner ?? generateLocalDraftId()
      ).then(
        (saved: CachedDraft | null) => {
          if (!saved) return
          resetForReinit()
          contentDraftIdRef.current = next
        },
        (err) => {
          console.error("Failed to persist draft content displaced by a repoint", err)
        }
      )
    },
    [
      saveDraft,
      cancelPendingSave,
      resetForReinit,
      initialContent,
      clearAttachments,
      scopeRegistryKey,
      getPendingAttachmentsSnapshot,
      contentDraftScope,
      draftKey,
      sendingAttachmentIds,
    ]
  )

  const pointerTransitionTailRef = useRef<Promise<void> | null>(null)
  useEffect(() => {
    const prev = prevLoadedIdRef.current
    const next = loadedDraftId ?? null
    prevLoadedIdRef.current = next
    if (prev === next) return
    const pending = pointerTransitionTailRef.current
    if (!pending) {
      const run = handlePointerTransition(prev, next)
      if (!run) return
      const tail: Promise<void> = run.then(() => {
        if (pointerTransitionTailRef.current === tail) pointerTransitionTailRef.current = null
      })
      pointerTransitionTailRef.current = tail
      return
    }
    const tail: Promise<void> = pending
      .then(() => handlePointerTransition(prev, next) ?? undefined)
      .then(() => {
        if (pointerTransitionTailRef.current === tail) pointerTransitionTailRef.current = null
      })
    pointerTransitionTailRef.current = tail
  }, [loadedDraftId, handlePointerTransition])

  useEffect(() => {
    const uploaded = persistableAttachments(pendingAttachments, sendingAttachmentIds)

    if (suspendAttachmentPersistence.current) {
      const hasStaleAttachments = uploaded.some((attachment) => staleAttachmentIdsRef.current.has(attachment.id))
      if (!hasStaleAttachments && hasInitialized.current) {
        suspendAttachmentPersistence.current = false
      }
      if (suspendAttachmentPersistence.current) {
        return
      }
    }

    const uploadedToPersist = uploaded.filter((attachment) => !restoredAttachmentIdsRef.current.has(attachment.id))

    if (hasInitialized.current && uploadedToPersist.length > 0) {
      for (const a of uploadedToPersist) {
        addDraftAttachment(a)
      }
    }
  }, [pendingAttachments, addDraftAttachment, sendingAttachmentIds])

  const handleContentChange = useCallback(
    (newContent: JSONContent) => {
      userEngagedRef.current = true
      awaitingRehydrateRef.current = false
      setContent(newContent)
      saveDraftDebounced(newContent)
    },
    [saveDraftDebounced]
  )

  const restoreUnsent = useCallback(
    (unsent: JSONContent[]) => {
      const restored = unsentAheadOfTyped(unsent, contentRef.current)
      handleContentChange(restored)
      return restored
    },
    [handleContentChange]
  )

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      removeAttachment(id)
      removeDraftAttachment(id)
    },
    [removeAttachment, removeDraftAttachment]
  )

  const adoptAttachments = useCallback(
    (attachments: DraftAttachment[]) => {
      if (attachments.length === 0) return
      for (const attachment of attachments) restoredAttachmentIdsRef.current.add(attachment.id)
      restoreAttachments(attachments)
      for (const attachment of attachments) addDraftAttachment(attachment)
    },
    [restoreAttachments, addDraftAttachment]
  )

  const releaseAttachments = useCallback(
    (attachmentIds: readonly string[]) => {
      if (attachmentIds.length === 0) return
      forgetAttachments(attachmentIds)
      for (const id of attachmentIds) removeDraftAttachment(id)
    },
    [forgetAttachments, removeDraftAttachment]
  )

  const handleCancelAttachmentUpload = useCallback(
    (id: string) => {
      cancelUpload(id)
      removeDraftAttachment(id)
    },
    [cancelUpload, removeDraftAttachment]
  )

  const hasContent = hasDocContent(content)

  const contextRefsReady = savedContextRefs.every(
    (ref: DraftContextRef) => ref.status === "ready" || ref.status === "inline"
  )
  const hasPayload = hasContent || uploadedIds.length > 0 || savedContextRefs.length > 0
  const isSendable = hasPayload && !isReserving && contextRefsReady
  const canSend = isSendable && !isSending

  return {
    content,
    setContent,
    handleContentChange,
    restoreUnsent,

    pendingAttachments,
    getPendingAttachmentsSnapshot,
    uploadedIds,
    isUploading,
    hasFailed,
    fileInputRef,
    handleFileSelect,
    handleRemoveAttachment,
    handleCancelAttachmentUpload,
    uploadFile,
    imageCount,

    contextRefs: savedContextRefs,

    canSend,
    isSendable,
    isSending,
    setIsSending,

    flushDraft,
    flushDraftWithResult,
    markNeedsRehydrate: resetForReinit,

    clearDraft,
    resolveDraft,
    clearAttachments,
    adoptAttachments,
    releaseAttachments,

    isLoaded: isDraftLoaded,
    isDecrypting,
    decryptFailed,
    isStashClaimant,
  }
}
