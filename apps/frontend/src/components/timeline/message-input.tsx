import { memo, useState, useCallback, useEffect, useMemo, useReducer, useRef, type ComponentProps } from "react"
import { toast } from "sonner"
import { useNavigate } from "react-router-dom"
import { useStableCallback } from "@/hooks/use-stable-callback"
import {
  hasDocContent,
  useDraftComposer,
  getDraftMessageKey,
  useStreamOrDraft,
  useComposerHeightPublish,
  useStashComposer,
  useStashParamDraftRow,
  useDecryptedDraftPreviews,
  useStashedDraftOrigins,
  useMentionStreamContext,
  useComposerTarget,
  useMountedComposerCount,
  clearComposerTarget,
} from "@/hooks"
import { useIsMobile } from "@/hooks/use-mobile"
import { relocateLoadedDraft, stashLoadedDraft } from "@/hooks/use-draft-message"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { DraftPromotionAbortedError, getDraftPromotionSource } from "@/lib/draft-promotions"
import { GUEST_DM_CLOSED_REASON, isGuestDmPolicyError } from "@/lib/guest-dm-policy"
import { isPrivacyConfirmationError } from "@/lib/share-privacy-toast"
import { useSharePrivacyConfirm } from "@/hooks/use-share-privacy-confirm"
import { usePreferences } from "@/contexts"
import { useConnectionState } from "@/components/layout/connection-status"
import {
  ConversationReplyStrip,
  ConversationReplyStripPlaceholder,
  FloatingComposerShell,
  ComposerDisabledNotice,
  MessageComposer,
  ScheduledMessagesPicker,
} from "@/components/composer"
import type { ComposerControlHandle, ComposerDisabledReason, ComposerSubmitOptions } from "@/components/composer"
import { useScheduleMessage } from "@/hooks"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import { useLatest } from "@/hooks/use-latest"
import { referenceAudienceTargetFor, useReferenceAudience } from "@/hooks/use-reference-audience"
import { buildImageIndexByAttachment, isMaterializableAttachment } from "./attachment-image-index"
import { useEditLastMessage } from "./edit-last-message-context"
import { useQuoteReply, appendQuoteReplyNode, type QuoteReplyData } from "./quote-reply-context"
import { useConversationReply, type ConversationReplyData } from "./conversation-reply-context"
import { useConversationBoardPost } from "@/hooks/use-conversations"
import { boardPostLastActiveStreamId } from "@/lib/board/reply-plan"
import { boardReplyDraftKey, parseBoardDraftKey } from "@/lib/board/draft-keys"
import { usePanel, createConversationPanelId } from "@/contexts"
import { ComposePanePortal, ComposingInPaneBar, useComposePane } from "@/components/composer/compose-pane"
import { consumeSnippetRequest, subscribeSnippetRequest } from "@/stores/snippet-request-store"
import { requestConversationReplyOpen } from "@/stores/conversation-reply-open-store"
import {
  EMPTY_ENQUEUE_ERROR,
  SCHEDULED_ENQUEUE_ERROR,
  useComposerCommandSend,
} from "@/components/composer/use-composer-command-send"
import { useComposerHandoffDrain } from "@/components/composer/use-composer-handoff-drain"
import { StreamTypes, type JSONContent } from "@threahq/types"
import { useStreamFromStore } from "@/stores/stream-store"
import type { PendingAttachment } from "@/hooks/use-attachments"
import {
  ComposerEncryptionNotice,
  ENCRYPTED_DICTATION_BLOCKED_REASON,
} from "@/components/encryption/stream-encryption-affordance"

interface MessageInputProps {
  workspaceId: string
  streamId: string
  disabled?: boolean
  disabledReason?: ComposerDisabledReason
  sharedCopy?: boolean
  autoFocus?: boolean
  onComposerHeightChange?: (px: number, opts: { initial: boolean }) => void
  onMobileTypingChange?: (typing: boolean) => void
  onSent?: () => void
}

function attachmentMatchKey(attachment: Pick<PendingAttachment, "filename" | "mimeType">): string {
  return `${attachment.filename}::${attachment.mimeType}`
}

export function extractUploadedAttachments(content: JSONContent): Array<{
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
}> {
  const attachments = new Map<string, { id: string; filename: string; mimeType: string; sizeBytes: number }>()

  const visitNode = (node: JSONContent): void => {
    if (
      node.type === "attachmentReference" &&
      typeof node.attrs?.id === "string" &&
      !node.attrs.id.startsWith("temp_") &&
      typeof node.attrs?.filename === "string" &&
      typeof node.attrs?.mimeType === "string" &&
      typeof node.attrs?.sizeBytes === "number"
    ) {
      attachments.set(node.attrs.id, {
        id: node.attrs.id,
        filename: node.attrs.filename,
        mimeType: node.attrs.mimeType,
        sizeBytes: node.attrs.sizeBytes,
      })
    }

    for (const child of node.content ?? []) {
      visitNode(child)
    }
  }

  visitNode(content)
  return Array.from(attachments.values())
}

export function materializePendingAttachmentReferences(
  content: JSONContent,
  pendingAttachments: PendingAttachment[]
): JSONContent {
  const uploadedQueues = new Map<string, PendingAttachment[]>()
  const materializableAttachments: PendingAttachment[] = []
  const materializableAttachmentById = new Map<string, PendingAttachment>()
  const imageIndexByAttachment = buildImageIndexByAttachment(pendingAttachments)
  for (const attachment of pendingAttachments) {
    if (!isMaterializableAttachment(attachment)) continue
    materializableAttachments.push(attachment)
    materializableAttachmentById.set(attachment.id, attachment)
    const key = attachmentMatchKey(attachment)
    const queue = uploadedQueues.get(key)
    if (queue) {
      queue.push(attachment)
    } else {
      uploadedQueues.set(key, [attachment])
    }
  }

  const matchedAttachments = new Set<PendingAttachment>()
  const takeUnmatchedAttachment = (key: string): PendingAttachment | undefined => {
    const queue = uploadedQueues.get(key)
    let attachment = queue?.shift()
    while (attachment && matchedAttachments.has(attachment)) {
      attachment = queue?.shift()
    }
    return attachment
  }

  const visitNode = (node: JSONContent): JSONContent => {
    if (node.type === "attachmentReference") {
      const filename = typeof node.attrs?.filename === "string" ? node.attrs.filename : ""
      const mimeType =
        typeof node.attrs?.mimeType === "string" && node.attrs.mimeType.length > 0
          ? node.attrs.mimeType
          : "application/octet-stream"
      const isImage = mimeType.startsWith("image/")
      const nodeId = typeof node.attrs?.id === "string" ? node.attrs.id : ""
      const hasRealId = nodeId.length > 0 && !nodeId.startsWith("temp_")
      const matchedUpload = hasRealId
        ? materializableAttachmentById.get(nodeId)
        : takeUnmatchedAttachment(attachmentMatchKey({ filename, mimeType }))
      const existingImageIndex =
        isImage && typeof node.attrs?.imageIndex === "number" && node.attrs.imageIndex > 0
          ? node.attrs.imageIndex
          : null

      if (matchedUpload) {
        matchedAttachments.add(matchedUpload)
        return {
          ...node,
          attrs: {
            ...node.attrs,
            id: matchedUpload.id,
            filename: matchedUpload.filename,
            mimeType: matchedUpload.mimeType,
            sizeBytes: matchedUpload.sizeBytes,
            status: "uploaded",
            imageIndex: isImage ? (existingImageIndex ?? imageIndexByAttachment.get(matchedUpload) ?? null) : null,
            error: null,
          },
        }
      }
    }

    if (!node.content) {
      return node
    }

    return {
      ...node,
      content: node.content.map((child) => visitNode(child)),
    }
  }

  const materializedContent = visitNode(content)
  const remainingAttachments = materializableAttachments.filter((attachment) => !matchedAttachments.has(attachment))
  if (remainingAttachments.length === 0) {
    return materializedContent
  }

  const fallbackParagraph: JSONContent = {
    type: "paragraph",
    content: remainingAttachments.flatMap((attachment, index) => {
      const isImage = attachment.mimeType.startsWith("image/")
      const imageIndex = isImage ? (imageIndexByAttachment.get(attachment) ?? null) : null

      const nodes: JSONContent[] = [
        {
          type: "attachmentReference",
          attrs: {
            id: attachment.id,
            filename: attachment.filename,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            status: "uploaded",
            imageIndex,
            error: null,
          },
        },
      ]

      if (index < remainingAttachments.length - 1) {
        nodes.push({ type: "text", text: " " })
      }

      return nodes
    }),
  }

  return {
    ...materializedContent,
    type: materializedContent.type ?? "doc",
    content: [...(materializedContent.content ?? []), fallbackParagraph],
  }
}

const MemoizedMessageComposer = memo(function MemoizedMessageComposer(props: ComponentProps<typeof MessageComposer>) {
  return <MessageComposer {...props} />
})

export const MessageInput = memo(MessageInputComponent)

function MessageInputComponent({
  workspaceId,
  streamId,
  disabled,
  disabledReason,
  sharedCopy = false,
  autoFocus,
  onComposerHeightChange,
  onMobileTypingChange,
  onSent,
}: MessageInputProps) {
  const editLastCtx = useEditLastMessage()
  const triggerEditLast = editLastCtx?.triggerEditLast
  const scrollToMessage = editLastCtx?.scrollToMessage
  const navigate = useNavigate()
  const { preferences } = usePreferences()
  const { stream, sendMessage } = useStreamOrDraft(workspaceId, streamId)
  const scheduleMessageMutation = useScheduleMessage(workspaceId)
  const hostScope = getDraftMessageKey({ type: "stream", streamId })

  const { planSend, dispatchCommand, canOpenAside, openAsideHere } = useComposerCommandSend(workspaceId, streamId)

  const streamContext = useMentionStreamContext(workspaceId, stream)

  const isMobile = useIsMobile()
  const e2eEnabled = stream?.e2eEnabled === true
  const e2eRootStreamId = e2eEnabled ? (stream?.rootStreamId ?? streamId) : undefined

  const { scope: storedTarget, isResolved: targetResolved } = useComposerTarget(workspaceId, hostScope)
  const parsedTarget = storedTarget ? parseBoardDraftKey(storedTarget) : null
  const targetConversationId =
    parsedTarget && (parsedTarget.kind === "reply" || parsedTarget.kind === "branch-reply")
      ? parsedTarget.conversationId
      : null
  const { post: conversationReplyPost, notFound: conversationReplyNotFound } = useConversationBoardPost(
    workspaceId,
    targetConversationId
  )
  const targetUnresolvable = (storedTarget !== null && !targetConversationId) || conversationReplyNotFound

  const gestureArmedIdRef = useRef<{ host: string; conversationId: string } | null>(null)

  const effectiveTargetRef = useRef<string | null>(null)
  const mountedOnTargetRef = useRef(0)
  const disarmTarget = useCallback(async () => {
    gestureArmedIdRef.current = null
    const vacated = effectiveTargetRef.current
    await clearComposerTarget(workspaceId, hostScope)
    if (!vacated || mountedOnTargetRef.current > 1) return
    try {
      await composerRef.current.flushDraft()
    } catch (err) {
      console.error("[composer] flush before disarm failed", err)
    }
    try {
      await stashLoadedDraft(workspaceId, vacated, { putAway: false })
    } catch (err) {
      console.error("[composer] could not release the disarmed draft", err)
    }
  }, [hostScope, workspaceId])
  const disarm = useCallback(() => {
    void disarmTarget()
  }, [disarmTarget])

  useEffect(() => {
    if (!targetUnresolvable) return
    console.error(`[composer] dropping unresolvable target for ${hostScope}: ${storedTarget}`)
    disarm()
  }, [targetUnresolvable, hostScope, storedTarget, disarm])
  const effectiveTarget =
    targetResolved && !e2eEnabled && targetConversationId && !targetUnresolvable ? storedTarget : null
  const mountedOnTarget = useMountedComposerCount(workspaceId, effectiveTarget)
  effectiveTargetRef.current = effectiveTarget
  mountedOnTargetRef.current = mountedOnTarget
  const armedConversationId = effectiveTarget ? targetConversationId : null
  const conversationReplyTopic = conversationReplyPost?.conversation.topicSummary ?? null
  const conversationReplyLastActiveStreamId = conversationReplyPost
    ? boardPostLastActiveStreamId(conversationReplyPost)
    : null

  const draftKey = effectiveTarget ?? hostScope
  const promotedFromDraftId = getDraftPromotionSource(workspaceId, streamId)
  const composerScopeId =
    effectiveTarget ?? getDraftMessageKey({ type: "stream", streamId: promotedFromDraftId ?? streamId })
  const syncEngine = useOptionalSyncEngine()
  const sendLineRef = useRef({
    writes: Promise.resolve(),
    resolves: Promise.resolve(),
    waiting: [] as Array<{ streamId: string; content: JSONContent }>,
    claimedAttachmentIds: new Set<string>(),
    inFlight: 0,
  })
  const composer = useDraftComposer({
    workspaceId,
    draftKey,
    scopeId: composerScopeId,
    e2eStreamId: e2eRootStreamId,
    sendingAttachmentIds: sendLineRef.current.claimedAttachmentIds,
  })
  const audienceTarget = referenceAudienceTargetFor(streamId, stream)
  const { sendWarning, audienceByStreamId, awaitSendWarning } = useReferenceAudience({
    workspaceId,
    target: audienceTarget,
    content: composer.content,
  })
  const quoteReplyCtx = useQuoteReply()
  const isAsideComposer = useStreamFromStore(workspaceId, streamId)?.type === StreamTypes.ASIDE
  const schedulingHidden = isAsideComposer || sharedCopy || e2eEnabled

  const stash = useStashComposer(composer, workspaceId, draftKey, { targetHost: hostScope, disarmTarget })
  const stashParamRow = useStashParamDraftRow(workspaceId)
  const stashParamWantsHostScope = !!effectiveTarget && stashParamRow?.scope === hostScope
  const stashPreviewInputs = useMemo(
    () => stash.drafts.map((draft) => ({ draft, rootStreamId: e2eRootStreamId })),
    [stash.drafts, e2eRootStreamId]
  )
  const stashPreviews = useDecryptedDraftPreviews(workspaceId, stashPreviewInputs)
  const stashOrigins = useStashedDraftOrigins(workspaceId, stash.originByDraftId)

  const composerRef = useRef(composer)
  const armConversationPendingRef = useRef(false)
  const removeConversationFilingPendingRef = useRef(false)
  const mobileChromeOpenRef = useRef(false)
  const [preserveConversationStripSpace, setPreserveConversationStripSpace] = useState(false)
  composerRef.current = composer
  const currentStreamId = useLatest(streamId)

  const composerFocusRef = useRef<ComposerControlHandle | null>(null)

  useEffect(() => {
    if (!quoteReplyCtx) return
    return quoteReplyCtx.registerHandler((data: QuoteReplyData) => {
      composerRef.current.setContent(appendQuoteReplyNode(composerRef.current.content, data))
      composerFocusRef.current?.focusAfterQuoteReply()
    })
  }, [quoteReplyCtx])

  const conversationReplyCtx = useConversationReply()
  const { openPanel } = usePanel()
  useEffect(() => {
    if (!conversationReplyCtx) return
    return conversationReplyCtx.registerHandler((data: ConversationReplyData) => {
      if (armConversationPendingRef.current) return
      armConversationPendingRef.current = true
      gestureArmedIdRef.current = { host: hostScope, conversationId: data.conversationId }
      const targetScope = boardReplyDraftKey(data.conversationId)
      void (async () => {
        try {
          await composerRef.current.flushDraft({ keepEmpty: true })
          await relocateLoadedDraft(workspaceId, draftKey, targetScope, { targetHost: hostScope })
          syncEngine?.kickOperationQueue()
        } catch (err) {
          gestureArmedIdRef.current = null
          console.error("[composer] could not change the conversation filing", err)
        } finally {
          armConversationPendingRef.current = false
        }
      })()
    })
  }, [conversationReplyCtx, workspaceId, hostScope, draftKey, syncEngine])

  const removeConversationFiling = useCallback(async () => {
    const vacated = effectiveTarget
    if (!vacated || removeConversationFilingPendingRef.current) return
    removeConversationFilingPendingRef.current = true
    try {
      await composerRef.current.flushDraft({ keepEmpty: true })
      await relocateLoadedDraft(workspaceId, vacated, hostScope, { targetHost: hostScope })
      gestureArmedIdRef.current = null
      syncEngine?.kickOperationQueue()
    } catch (err) {
      setPreserveConversationStripSpace(false)
      console.error("[composer] could not remove the conversation filing", err)
    } finally {
      removeConversationFilingPendingRef.current = false
    }
  }, [effectiveTarget, workspaceId, hostScope, syncEngine])

  const dismissConversationFiling = useCallback(() => {
    setPreserveConversationStripSpace(isMobile && mobileChromeOpenRef.current)
    void removeConversationFiling()
  }, [isMobile, removeConversationFiling])

  const handleMobileChromeOpenChange = useCallback((open: boolean) => {
    mobileChromeOpenRef.current = open
    if (!open) setPreserveConversationStripSpace(false)
  }, [])

  useEffect(() => {
    if (stashParamWantsHostScope) disarm()
  }, [stashParamWantsHostScope, disarm])

  useEffect(() => {
    if (!effectiveTarget || mountedOnTarget <= 1) return
    gestureArmedIdRef.current = null
    void clearComposerTarget(workspaceId, hostScope)
  }, [effectiveTarget, mountedOnTarget, workspaceId, hostScope])

  const redirectReplyToPanel = useCallback(
    (conversationId: string) => {
      requestConversationReplyOpen(workspaceId, conversationId)
      openPanel(createConversationPanelId(conversationId))
      disarm()
    },
    [workspaceId, openPanel, disarm]
  )

  const routedArmIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!armedConversationId) {
      routedArmIdRef.current = null
      return
    }
    if (routedArmIdRef.current === armedConversationId) return
    const gesture = gestureArmedIdRef.current
    if (gesture?.host !== hostScope || gesture.conversationId !== armedConversationId) {
      routedArmIdRef.current = armedConversationId
      return
    }
    const target = conversationReplyLastActiveStreamId
    if (!target) return
    routedArmIdRef.current = armedConversationId
    gestureArmedIdRef.current = null
    if (target === streamId) composerFocusRef.current?.focus()
    else redirectReplyToPanel(armedConversationId)
  }, [armedConversationId, conversationReplyLastActiveStreamId, redirectReplyToPanel, streamId, hostScope])

  useComposerHandoffDrain({
    workspaceId,
    target: streamId,
    draftKey,
    composer,
    stash,
    controlRef: composerFocusRef,
  })

  useEffect(() => {
    const open = () => composerFocusRef.current?.openSnippetEditor()
    if (consumeSnippetRequest(workspaceId, streamId)) open()
    return subscribeSnippetRequest(workspaceId, streamId, () => {
      if (consumeSnippetRequest(workspaceId, streamId)) open()
    })
  }, [workspaceId, streamId])

  const [error, setError] = useState<string | null>(null)
  const composePane = useComposePane(streamId, { claim: !(disabled && disabledReason), offer: !isAsideComposer })
  const expanded = composePane.open
  const collapse = composePane.close
  const messageSendMode = preferences?.messageSendMode ?? "enter"
  const connectionState = useConnectionState()
  const isOffline = connectionState === "offline"

  const composerHeightRef = useComposerHeightPublish({ onHeightChange: onComposerHeightChange })

  useEffect(() => {
    setError(null)
    setPreserveConversationStripSpace(false)
  }, [streamId])

  const { block: blockOnPrivacy, clear: clearPrivacyBlock } = useSharePrivacyConfirm({
    toastId: `share-privacy-draft-${streamId}`,
    content: composer.content,
    confirmLabel: "Share anyway",
    onConfirm: () => void handleSubmit(undefined, { confirmedPrivacyWarning: true }),
  })

  const [sendsInFlight, setSendsInFlight] = useState(0)
  const [claimsVersion, bumpClaimsVersion] = useReducer((version: number) => version + 1, 0)
  const changeSendsInFlight = (delta: number) => {
    const line = sendLineRef.current
    line.inFlight += delta
    setSendsInFlight(line.inFlight)
    bumpClaimsVersion()
    composer.setIsSending(line.inFlight > 0)
  }
  const trayAttachments = useMemo(
    () =>
      composer.pendingAttachments.filter((attachment) => !sendLineRef.current.claimedAttachmentIds.has(attachment.id)),
    [composer.pendingAttachments, claimsVersion]
  )
  const canSubmit =
    composer.canSend ||
    (sendsInFlight > 0 && composer.isSendable && hasDocContent(composer.content) && !armedConversationId)

  const handleSubmit = useStableCallback(async (editorContent?: JSONContent, options?: ComposerSubmitOptions) => {
    if (!canSubmit) return
    clearPrivacyBlock()

    const line = sendLineRef.current
    const pendingAttachments = composer
      .getPendingAttachmentsSnapshot()
      .filter((attachment) => !line.claimedAttachmentIds.has(attachment.id))
    const liveContent = editorContent ?? composer.content
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)

    const sendPlan = planSend(normalizedContent)
    if (sendPlan?.kind === "empty-enqueue") {
      setError(EMPTY_ENQUEUE_ERROR)
      return
    }
    setError(null)
    const command = sendPlan?.kind === "command" ? sendPlan : null
    const enqueuePlan = sendPlan?.kind === "enqueue-message" ? sendPlan : null

    if (!command && armedConversationId && conversationReplyLastActiveStreamId !== streamId) {
      redirectReplyToPanel(armedConversationId)
      toast.info("Opening the conversation to reply — your draft came with it.")
      return
    }

    const messageContent = enqueuePlan?.content ?? normalizedContent
    const attachments = command ? [] : extractUploadedAttachments(messageContent)
    const attachmentIds = attachments.map((attachment) => attachment.id)

    composer.setContent(EMPTY_DOC)
    collapse()
    const sentFrom = streamId
    const entry = { streamId: sentFrom, content: liveContent }
    line.waiting.push(entry)
    for (const id of attachmentIds) line.claimedAttachmentIds.add(id)
    changeSendsInFlight(1)
    const leaveLine = () => {
      for (const id of attachmentIds) line.claimedAttachmentIds.delete(id)
      changeSendsInFlight(-1)
    }

    const writeTurn = line.writes
    let endWriteTurn = () => {}
    line.writes = new Promise((resolve) => (endWriteTurn = resolve))
    let result: Awaited<ReturnType<typeof sendMessage>> = {}
    let dispatchFailed = false
    try {
      await writeTurn
      if (!line.waiting.includes(entry)) {
        leaveLine()
        return
      }
      if (command) {
        await dispatchCommand(command, normalizedContent)
      } else {
        result = await sendMessage({
          contentJson: messageContent,
          attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
          attachments: attachments.length > 0 ? attachments : undefined,
          ...(enqueuePlan && { enqueue: true as const }),
          confirmedPrivacyWarning: options?.confirmedPrivacyWarning,
          conversation: armedConversationId ? { intent: "existing", conversationId: armedConversationId } : undefined,
        })
      }
    } catch (error) {
      if (command) {
        dispatchFailed = true
        setError("Failed to queue command. Please try again.")
      } else {
        const at = line.waiting.indexOf(entry)
        const takenBack = line.waiting.filter((waiting, index) => index >= at && waiting.streamId === sentFrom)
        line.waiting = line.waiting.filter((waiting) => !takenBack.includes(waiting))
        const sendFailure =
          stream?.isDraft === false
            ? "Failed to send message. Please try again."
            : "Failed to create stream. Please try again."
        if (!(error instanceof DraftPromotionAbortedError) && currentStreamId() === sentFrom) {
          const restored = composerRef.current.restoreUnsent(takenBack.map((waiting) => waiting.content))
          if (isPrivacyConfirmationError(error)) blockOnPrivacy(restored)
          else setError(isGuestDmPolicyError(error) ? GUEST_DM_CLOSED_REASON : sendFailure)
        }
        leaveLine()
        return
      }
    } finally {
      endWriteTurn()
    }
    line.waiting.splice(line.waiting.indexOf(entry), 1)
    if (!command) onSent?.()

    const resolveTurn = line.resolves
    let endResolveTurn = () => {}
    line.resolves = new Promise((resolve) => (endResolveTurn = resolve))
    try {
      await resolveTurn
      if (!command) disarm()
      try {
        await composer.resolveDraft({
          content: liveContent,
          attachmentIds: command ? pendingAttachments.map((attachment) => attachment.id) : attachmentIds,
        })
      } catch {
        if (!dispatchFailed) {
          setError(
            command
              ? "Command queued, but the draft could not be updated."
              : "Message sent, but the draft could not be updated."
          )
        }
      }
      if (result.navigateTo) {
        navigate(result.navigateTo, { replace: result.replace ?? false })
      }
    } finally {
      endResolveTurn()
      leaveLine()
    }
  })

  const handleSchedule = useStableCallback(async (when: Date, options?: ComposerSubmitOptions) => {
    if (!composer.canSend) return
    const plan = planSend(composer.content)
    if (plan && plan.kind !== "command") {
      setError(SCHEDULED_ENQUEUE_ERROR)
      return
    }

    composer.setIsSending(true)
    setError(null)

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const liveContent = composer.content
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)
    const attachments = extractUploadedAttachments(normalizedContent)
    const attachmentIds = attachments.map((a) => a.id)

    const filesIntoDriftedConversation =
      armedConversationId !== null && conversationReplyLastActiveStreamId !== streamId

    try {
      composer.setContent(EMPTY_DOC)
      collapse()
      await scheduleMessageMutation.mutateAsync({
        streamId,
        contentJson: normalizedContent,
        attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
        scheduledFor: when.toISOString(),
        conversation: armedConversationId ? { intent: "existing", conversationId: armedConversationId } : undefined,
        confirmedPrivacyWarning: options?.confirmedPrivacyWarning,
      })
    } catch (err) {
      if (currentStreamId() === streamId) composerRef.current.restoreUnsent([liveContent])
      const message = err instanceof Error ? err.message : "Could not schedule message"
      setError(message)
      composer.setIsSending(false)
      return
    }

    try {
      disarm()
      try {
        await composer.resolveDraft({ content: liveContent, attachmentIds })
      } catch {
        setError("Message scheduled, but the draft could not be updated.")
      }
      if (filesIntoDriftedConversation) {
        toast.info("Scheduled — this reply will file into the conversation when it sends.")
      }
    } finally {
      composer.setIsSending(false)
    }
  })

  const handleEditLastMessage = useStableCallback(() => {
    const unmountedId = triggerEditLast?.()
    if (!unmountedId) return
    const scrolled = scrollToMessage?.(unmountedId) ?? false
    if (!scrolled) {
      const el = document.querySelector(`[data-message-id="${CSS.escape(unmountedId)}"]`)
      el?.scrollIntoView({ block: "center" })
    }
    const deadline = performance.now() + 1200
    const retry = () => {
      if (triggerEditLast?.() === null) return
      if (performance.now() >= deadline) return
      setTimeout(retry, 60)
    }
    setTimeout(retry, 80)
  })
  const canSend = composer.canSend
  const isSending = composer.isSending
  const handleStashDraft = useStableCallback(stash.handleStashDraft)
  const handleRestoreStashed = useStableCallback(stash.handleRestoreStashed)
  const handleDeleteStashed = useStableCallback(stash.handleDeleteStashed)
  const handleOpenAside = useStableCallback(openAsideHere)
  const stashedDrafts = useMemo(
    () =>
      isAsideComposer
        ? undefined
        : {
            workspaceId,
            drafts: stash.drafts,
            previewById: stashPreviews,
            originById: stashOrigins,
            canStashCurrent: canSend,
            onStashCurrent: handleStashDraft,
            onRestore: handleRestoreStashed,
            onDelete: handleDeleteStashed,
            onOpenChange: stash.setPileOpen,
            controlsDisabled: isSending,
          },
    [
      isAsideComposer,
      workspaceId,
      stash.drafts,
      stashPreviews,
      stashOrigins,
      canSend,
      handleStashDraft,
      handleRestoreStashed,
      handleDeleteStashed,
      stash.setPileOpen,
      isSending,
    ]
  )
  const scheduledMessagesTrigger = useMemo(
    () =>
      schedulingHidden ? undefined : (
        <ScheduledMessagesPicker
          workspaceId={workspaceId}
          streamId={streamId}
          canSchedule={canSend}
          onSchedule={handleSchedule}
          controlsDisabled={isSending}
        />
      ),
    [schedulingHidden, workspaceId, streamId, canSend, handleSchedule, isSending]
  )
  const scheduledMessagesTriggerFab = useMemo(
    () =>
      schedulingHidden ? undefined : (
        <ScheduledMessagesPicker
          workspaceId={workspaceId}
          streamId={streamId}
          canSchedule={canSend}
          onSchedule={handleSchedule}
          controlsDisabled={isSending}
          size="fab"
        />
      ),
    [schedulingHidden, workspaceId, streamId, canSend, handleSchedule, isSending]
  )

  if (disabled && disabledReason) {
    return (
      <FloatingComposerShell ref={composerHeightRef} data-message-composer-root>
        <ComposerDisabledNotice reason={disabledReason} />
      </FloatingComposerShell>
    )
  }

  const offlinePlaceholder = isOffline ? "Type a message (sent when back online)" : undefined
  let composerPlaceholder = offlinePlaceholder
  if (composer.decryptFailed) composerPlaceholder = "Couldn't decrypt your saved draft"
  else if (composer.isDecrypting) composerPlaceholder = "Decrypting your draft…"
  else if (isAsideComposer && !isOffline) composerPlaceholder = "Ask about what you're reading"

  const composerProps = {
    content: composer.content,
    jumboEmojiPreview: true,
    dictationBlockedReason: e2eEnabled ? ENCRYPTED_DICTATION_BLOCKED_REASON : undefined,
    sendWarning,
    audienceByStreamId,
    awaitSendWarning,
    onContentChange: composer.handleContentChange,
    pendingAttachments: trayAttachments,
    onRemoveAttachment: composer.handleRemoveAttachment,
    onCancelAttachmentUpload: composer.handleCancelAttachmentUpload,
    contextRefs: composer.contextRefs,
    streamId,
    workspaceId,
    commandStreamId: streamId,
    fileInputRef: composer.fileInputRef,
    onFileSelect: composer.handleFileSelect,
    onFileUpload: composer.uploadFile,
    imageCount: composer.imageCount,
    onSubmit: handleSubmit,
    canSubmit,
    isSubmitting: composer.isSending,
    hasFailed: composer.hasFailed,
    placeholder: composerPlaceholder,
    messageSendMode,
    onMobileChromeOpenChange: handleMobileChromeOpenChange,
    onMobileTypingChange,
    scopeId: streamId,
    onEditLastMessage: triggerEditLast ? handleEditLastMessage : undefined,
    streamContext,
    composerRef: composerFocusRef,
    onStashDraft: isAsideComposer ? undefined : handleStashDraft,
    stashedDrafts,
    scheduledMessagesTrigger,
    onOpenAside: !isAsideComposer && canOpenAside ? handleOpenAside : undefined,
    scheduledMessagesTriggerFab,
  } as const

  let conversationReplyStrip = preserveConversationStripSpace ? <ConversationReplyStripPlaceholder /> : null
  if (armedConversationId) {
    conversationReplyStrip = (
      <ConversationReplyStrip
        title={conversationReplyTopic ?? "this conversation"}
        onCancel={dismissConversationFiling}
      />
    )
  }

  return (
    <>
      {composePane.slot && (
        <ComposePanePortal id={composePane.id} slot={composePane.slot}>
          {conversationReplyStrip}
          <div className="min-h-0 flex-1">
            <MemoizedMessageComposer {...composerProps} expanded autoFocus onCollapse={collapse} />
          </div>
        </ComposePanePortal>
      )}
      <FloatingComposerShell ref={composerHeightRef} data-message-composer-root>
        <ComposerEncryptionNotice workspaceId={workspaceId} encrypted={e2eEnabled} streamId={e2eRootStreamId} />
        {expanded ? (
          <ComposingInPaneBar draft={composer.content} onGoTo={composePane.goTo} onWriteHere={collapse} />
        ) : (
          <>
            {conversationReplyStrip}
            <MemoizedMessageComposer
              {...composerProps}
              autoFocus={autoFocus}
              expandHref={composePane.expandHref}
              sideHref={composePane.sideHref}
            />
          </>
        )}
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </FloatingComposerShell>
    </>
  )
}
