import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { CornerDownRight } from "@/components/icons"
import { StreamTypes } from "@threahq/types"
import { useQueueDraftMessage } from "@/hooks/use-queue-draft-message"
import { useBoardSubtopicDraftIndex, useScopeDraftPreview, useStashParamDraftRow } from "@/hooks"
import type { SubtopicDraftEntry } from "@/hooks"
import { rescopeScopeDrafts } from "@/hooks/use-draft-message"
import { parseBoardDraftKey } from "@/lib/board/draft-keys"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { CollapsedComposerBar } from "@/components/composer/collapsed-composer-bar"
import { createDraftPanelId } from "@/contexts"
import { collectBranchThreadStreamIds } from "@/hooks/use-conversation-graph"
import { InlineComposerForm, type InlineComposerSubmit } from "@/components/board/board-inline-composer"
import { useComposePaneDraftKeys } from "@/components/composer/compose-pane"
import { boardBranchReplyDraftKey, boardSubtopicDraftKey } from "@/lib/board/draft-keys"
import type { BranchConversationView } from "@/lib/board/branch-grouping"
import type { ConversationGraph, StreamStructuralIndex } from "@/hooks/use-conversation-graph"
import type { RenderableMessage } from "@/components/message/message-item"

export type OpenInlineComposer =
  | { kind: "new-subtopic"; streamId: string; messageId: string; restoreStashedId?: string | null }
  | { kind: "branch-reply"; conversationId: string; threadStreamId: string; restoreStashedId?: string | null }

function subtopicStreamInPane(paneDraftKeys: ReadonlySet<string>, messageId: string): string | null {
  for (const key of paneDraftKeys) {
    const parsed = parseBoardDraftKey(key)
    if (parsed?.kind === "subtopic" && parsed.messageId === messageId) return parsed.streamId
  }
  return null
}

const E2E_REPLY_MESSAGE = "Encrypted notes can't be replied to from the board yet — open the note to reply there."
const E2E_SUBTOPIC_MESSAGE = "Can't start a sub-topic in an encrypted note here."

function BranchTailAffordance({
  workspaceId,
  scope,
  onOpen,
}: {
  workspaceId: string
  scope: string
  onOpen: (restoreStashedId: string | null) => void
}) {
  const draft = useScopeDraftPreview(workspaceId, scope)
  return (
    <div className="mt-3 flex items-center gap-2">
      <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <CollapsedComposerBar
        className="flex-1"
        draft={draft}
        placeholder="Reply…"
        onClick={() => onOpen(draft && !draft.isCheckedOut ? draft.draftId : null)}
      />
    </div>
  )
}

function SubtopicDraftIndicator({
  entry,
  onOpen,
}: {
  entry: SubtopicDraftEntry
  onOpen: (restoreStashedId: string | null) => void
}) {
  return (
    <div className="mt-2 flex items-center gap-2">
      <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <CollapsedComposerBar
        className="flex-1"
        draft={entry}
        placeholder="Reply…"
        onClick={() => onOpen(entry.isCheckedOut ? null : entry.draftId)}
      />
    </div>
  )
}

export interface ArmBranchTarget {
  conversationId: string
  threadStreamId: string
  title: string
}

export function useInlineBranchComposer(params: {
  workspaceId: string
  conversationId: string
  memberMessageIds: string[]
  index: StreamStructuralIndex
  graph: ConversationGraph
  onArmBranchReply?: (target: ArmBranchTarget, restoreStashedId: string | null) => void
  archived?: boolean
}): {
  branchStreamIds: string[]
  extraDraftPanelIds: string[]
  openComposer: OpenInlineComposer | null
  openNewSubtopic: (streamId: string, messageId: string) => void
  openBranchReply: (branch: BranchConversationView) => void
  queueExistingBranchReply: (
    conversationId: string,
    threadStreamId: string,
    input: InlineComposerSubmit
  ) => Promise<void>
  renderAfterMessage: (messageId: string) => ReactNode
  renderBranchTail: (branch: BranchConversationView) => ReactNode
  derivePendingBranches: (messagesById: Map<string, RenderableMessage>) => BranchConversationView[]
} {
  const { workspaceId, conversationId, memberMessageIds, index, graph, onArmBranchReply, archived = false } = params
  const { queueDraftMessage } = useQueueDraftMessage(workspaceId)
  const [openComposer, setOpenComposer] = useState<OpenInlineComposer | null>(null)
  const [pendingSubtopics, setPendingSubtopics] = useState<Array<{ streamId: string; messageId: string }>>([])

  const closeComposer = useCallback(() => setOpenComposer(null), [])
  const paneDraftKeys = useComposePaneDraftKeys()

  useEffect(() => {
    if (archived) setOpenComposer(null)
  }, [archived])

  const openNewSubtopic = useCallback(
    (streamId: string, messageId: string, restoreStashedId: string | null = null) =>
      setOpenComposer({ kind: "new-subtopic", streamId, messageId, restoreStashedId }),
    []
  )
  const openBranchReply = useCallback(
    (branch: BranchConversationView, restoreStashedId: string | null = null) =>
      setOpenComposer({
        kind: "branch-reply",
        conversationId: branch.conversationId,
        threadStreamId: branch.threadStreamId,
        restoreStashedId,
      }),
    []
  )

  const subtopicDraftIndex = useBoardSubtopicDraftIndex(workspaceId)

  useEffect(() => {
    if (openComposer !== null) return
    for (const entry of subtopicDraftIndex.values()) {
      const thread = index.threadsByAnchorId.get(entry.messageId)
      if (!thread) continue
      const branchPost = graph.conversationByAnchorStreamId.get(thread.id)
      if (!branchPost) continue
      void rescopeScopeDrafts(workspaceId, entry.scope, boardBranchReplyDraftKey(branchPost.id))
    }
  }, [subtopicDraftIndex, index, graph, workspaceId, openComposer])

  const memberKey = memberMessageIds.join(",")
  const branchStreamIds = useMemo(
    () => collectBranchThreadStreamIds({ conversationId, memberMessageIds, index, graph }),
    [conversationId, memberKey, index, graph]
  )

  const stashTarget = useStashParamDraftRow(workspaceId)
  const consumedStashRef = useRef<string | null>(null)
  useEffect(() => {
    if (archived) return
    if (!stashTarget || consumedStashRef.current === stashTarget.draftId) return
    const parsed = parseBoardDraftKey(stashTarget.scope)
    if (!parsed || parsed.kind === "reply") return
    if (parsed.kind === "branch-reply") {
      const branchPost = graph.conversationById.get(parsed.conversationId)
      const threadStreamId = branchPost?.conversation.streamId
      if (!threadStreamId || !branchStreamIds.includes(threadStreamId)) return
      consumedStashRef.current = stashTarget.draftId
      if (onArmBranchReply) {
        onArmBranchReply(
          {
            conversationId: parsed.conversationId,
            threadStreamId,
            title:
              effectiveConversationTitle(
                branchPost.conversation,
                [...index.threadsByAnchorId.values()].find((stream) => stream.id === threadStreamId)
              ) ?? "sub-topic",
          },
          stashTarget.draftId
        )
        return
      }
      setOpenComposer({ kind: "branch-reply", conversationId: parsed.conversationId, threadStreamId })
      return
    }
    if (graph.conversationIdByMemberMessageId.get(parsed.messageId) !== conversationId) return
    consumedStashRef.current = stashTarget.draftId
    setOpenComposer({ kind: "new-subtopic", streamId: parsed.streamId, messageId: parsed.messageId })
  }, [stashTarget, graph, branchStreamIds, conversationId, onArmBranchReply, archived])

  useEffect(() => {
    if (openComposer?.kind !== "branch-reply") return
    const openConversationId = openComposer.conversationId
    const pending = pendingSubtopics.find((p) => createDraftPanelId(p.streamId, p.messageId) === openConversationId)
    if (!pending) return
    const threadId = index.threadsByAnchorId.get(pending.messageId)?.id
    if (!threadId) return
    const childPost = graph.conversationByAnchorStreamId.get(threadId)
    if (!childPost) return
    setOpenComposer((current) =>
      current?.kind === "branch-reply" && current.conversationId === openConversationId
        ? { ...current, conversationId: childPost.id, threadStreamId: threadId }
        : current
    )
  }, [openComposer, pendingSubtopics, index, graph])

  const isGraphRendered = useCallback(
    (p: { messageId: string }) => {
      const threadId = index.threadsByAnchorId.get(p.messageId)?.id
      return !!threadId && graph.conversationByAnchorStreamId.has(threadId)
    },
    [index, graph]
  )
  useEffect(() => {
    setPendingSubtopics((prev) => {
      const next = prev.filter((p) => !isGraphRendered(p))
      return next.length === prev.length ? prev : next
    })
  }, [isGraphRendered])

  const extraDraftPanelIds = useMemo(() => {
    const ids = new Set<string>()
    if (openComposer?.kind === "new-subtopic")
      ids.add(createDraftPanelId(openComposer.streamId, openComposer.messageId))
    for (const p of pendingSubtopics) {
      ids.add(createDraftPanelId(p.streamId, p.messageId))
      const threadId = index.threadsByAnchorId.get(p.messageId)?.id
      if (threadId) ids.add(threadId)
    }
    return [...ids]
  }, [openComposer, pendingSubtopics, index])

  const derivePendingBranches = useCallback(
    (messagesById: Map<string, RenderableMessage>): BranchConversationView[] => {
      const out: BranchConversationView[] = []
      for (const p of pendingSubtopics) {
        const draftPanelId = createDraftPanelId(p.streamId, p.messageId)
        const threadId = index.threadsByAnchorId.get(p.messageId)?.id
        const rows: RenderableMessage[] = []
        for (const message of messagesById.values()) {
          if (message.streamId === draftPanelId || (threadId && message.streamId === threadId)) rows.push(message)
        }
        if (rows.length === 0) continue
        rows.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
        out.push({
          conversationId: draftPanelId,
          threadStreamId: threadId ?? draftPanelId,
          forkMessageId: p.messageId,
          title: "New sub-topic",
          displayDepth: 1,
          overflow: false,
          messages: rows,
          memberMessageIds: rows.map((m) => m.id),
          hiddenCount: 0,
          children: [],
          pending: true,
        })
      }
      return out
    },
    [pendingSubtopics, index]
  )

  const queueSubtopicSend = useCallback(
    async (streamId: string, messageId: string, input: InlineComposerSubmit) => {
      const draftPanelId = createDraftPanelId(streamId, messageId)
      await queueDraftMessage(input, {
        workspaceId,
        streamId: draftPanelId,
        streamCreation: { type: StreamTypes.THREAD, parentStreamId: streamId, parentAnchorId: messageId },
        draftId: draftPanelId,
        conversation: { intent: "newSubtopic" },
      })
    },
    [queueDraftMessage, workspaceId]
  )

  const submitNewSubtopic = useCallback(
    async (streamId: string, messageId: string, input: InlineComposerSubmit) => {
      setPendingSubtopics((prev) =>
        prev.some((p) => p.streamId === streamId && p.messageId === messageId)
          ? prev
          : [...prev, { streamId, messageId }]
      )
      try {
        await queueSubtopicSend(streamId, messageId, input)
      } catch (err) {
        setPendingSubtopics((prev) => prev.filter((p) => !(p.streamId === streamId && p.messageId === messageId)))
        throw err
      }
    },
    [queueSubtopicSend]
  )

  const pendingEntryFor = useCallback(
    (branch: BranchConversationView) =>
      branch.pending ? pendingSubtopics.find((p) => p.messageId === branch.forkMessageId) : undefined,
    [pendingSubtopics]
  )

  const queueExistingBranchReply = useCallback(
    async (branchConversationId: string, threadStreamId: string, input: InlineComposerSubmit) => {
      await queueDraftMessage(input, {
        workspaceId,
        streamId: threadStreamId,
        conversation: { intent: "existing", conversationId: branchConversationId },
      })
    },
    [queueDraftMessage, workspaceId]
  )

  const submitBranchReply = useCallback(
    async (branch: BranchConversationView, input: InlineComposerSubmit) => {
      const pendingEntry = pendingEntryFor(branch)
      if (pendingEntry) {
        await queueSubtopicSend(pendingEntry.streamId, pendingEntry.messageId, input)
        return
      }
      await queueExistingBranchReply(branch.conversationId, branch.threadStreamId, input)
    },
    [queueExistingBranchReply, pendingEntryFor, queueSubtopicSend]
  )

  const renderAfterMessage = useCallback(
    (messageId: string): ReactNode => {
      const openHere =
        openComposer?.kind === "new-subtopic" && openComposer.messageId === messageId ? openComposer : null
      const streamId = openHere?.streamId ?? subtopicStreamInPane(paneDraftKeys, messageId)
      if (streamId) {
        return (
          <InlineComposerForm
            workspaceId={workspaceId}
            streamId={streamId}
            memoAnchorStreamId={streamId}
            draftKey={boardSubtopicDraftKey(streamId, messageId)}
            placeholder="Start a sub-topic…"
            rejectE2e={E2E_SUBTOPIC_MESSAGE}
            commandConversationId={conversationId}
            restoreStashedIdOnMount={openHere?.restoreStashedId ?? null}
            onSubmit={(sendInput) => submitNewSubtopic(streamId, messageId, sendInput)}
            onClose={closeComposer}
          />
        )
      }
      const entry = subtopicDraftIndex.get(messageId)
      if (entry) {
        const thread = index.threadsByAnchorId.get(messageId)
        const materialized = thread !== undefined && graph.conversationByAnchorStreamId.has(thread.id)
        if (materialized) return null
        return (
          <SubtopicDraftIndicator
            entry={entry}
            onOpen={(restoreStashedId) => openNewSubtopic(entry.streamId, messageId, restoreStashedId)}
          />
        )
      }
      return null
    },
    [
      openComposer,
      paneDraftKeys,
      workspaceId,
      submitNewSubtopic,
      closeComposer,
      subtopicDraftIndex,
      openNewSubtopic,
      index,
      graph,
    ]
  )

  const renderBranchTail = useCallback(
    (branch: BranchConversationView): ReactNode => {
      const pendingEntry = pendingEntryFor(branch)
      const tailDraftKey = pendingEntry
        ? boardSubtopicDraftKey(pendingEntry.streamId, pendingEntry.messageId)
        : boardBranchReplyDraftKey(branch.conversationId)
      const openHere =
        openComposer?.kind === "branch-reply" && openComposer.conversationId === branch.conversationId
          ? openComposer
          : null
      if (openHere || paneDraftKeys.has(tailDraftKey)) {
        const hostStreamId = pendingEntry?.streamId ?? branch.threadStreamId
        return (
          <InlineComposerForm
            workspaceId={workspaceId}
            streamId={hostStreamId}
            memoAnchorStreamId={hostStreamId}
            draftKey={tailDraftKey}
            placeholder="Reply…"
            contextChip={branch.pending ? "Replying in this sub-topic" : `Replying in ${branch.title}`}
            rejectE2e={E2E_REPLY_MESSAGE}
            scheduleTarget={
              branch.pending ? undefined : { streamId: branch.threadStreamId, conversationId: branch.conversationId }
            }
            commandConversationId={conversationId}
            restoreStashedIdOnMount={openHere?.restoreStashedId ?? null}
            onSubmit={(sendInput) => submitBranchReply(branch, sendInput)}
            onClose={closeComposer}
          />
        )
      }
      const canArm = onArmBranchReply && !branch.pending
      return (
        <BranchTailAffordance
          workspaceId={workspaceId}
          scope={tailDraftKey}
          onOpen={(restoreStashedId) =>
            canArm
              ? onArmBranchReply(
                  { conversationId: branch.conversationId, threadStreamId: branch.threadStreamId, title: branch.title },
                  restoreStashedId
                )
              : openBranchReply(branch, restoreStashedId)
          }
        />
      )
    },
    [
      openComposer,
      paneDraftKeys,
      workspaceId,
      submitBranchReply,
      closeComposer,
      openBranchReply,
      pendingEntryFor,
      onArmBranchReply,
    ]
  )

  return {
    branchStreamIds,
    extraDraftPanelIds,
    openComposer,
    openNewSubtopic,
    openBranchReply,
    queueExistingBranchReply,
    renderAfterMessage,
    renderBranchTail,
    derivePendingBranches,
  }
}
