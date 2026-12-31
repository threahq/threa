import { useEffect, useMemo, useState } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { isRangeValid, serializeToMarkdown, sliceContent } from "@threahq/prosemirror"
import { db } from "@/db"
import { useActors } from "@/hooks/use-actors"
import { useSharedMessageSlot } from "@/components/slots/context"
import { useCanOpenStream } from "@/hooks/use-can-open-stream"
import type { AttachmentSummary, ContentRange, JSONContent, StreamType, Visibility } from "@threahq/types"

export interface SharedMessageResolved {
  status: "resolved"
  contentMarkdown: string
  authorId: string
  actorType: string
  authorName?: string
  editedAt: string | null
  attachments?: AttachmentSummary[]
  version?: number | null
  currentRevision?: number | null
  range?: ContentRange | null
  sourceReadable: boolean
}

export interface SharedMessageDeleted {
  status: "deleted"
}

export interface SharedMessageMissing {
  status: "missing"
}

export interface SharedMessagePending {
  status: "pending"
  showSkeleton: boolean
}

export interface SharedMessagePrivate {
  status: "private"
  sourceStreamKind: StreamType
  sourceVisibility: Visibility
}

export interface SharedMessageTruncated {
  status: "truncated"
  streamId: string
  messageId: string
}

export type SharedMessageSource =
  | SharedMessageResolved
  | SharedMessageDeleted
  | SharedMessageMissing
  | SharedMessagePending
  | SharedMessagePrivate
  | SharedMessageTruncated

const SKELETON_DELAY_MS = 300

export interface SharedMessageReference {
  workspaceId: string | undefined
  messageId: string
  streamId: string
  version: number | null
  range: ContentRange | null
}

export function useSharedMessageSource(reference: SharedMessageReference): SharedMessageSource {
  const { workspaceId, messageId, streamId: sourceStreamId, version } = reference
  const rangeFrom = reference.range?.from ?? null
  const rangeTo = reference.range?.to ?? null
  const range = useMemo<ContentRange | null>(
    () => (rangeFrom === null || rangeTo === null ? null : { from: rangeFrom, to: rangeTo }),
    [rangeFrom, rangeTo]
  )
  const hydrated = useSharedMessageSlot(messageId, version, range)
  const { findActorName } = useActors(workspaceId ?? "")
  const canOpenSourceStream = useCanOpenStream(workspaceId, sourceStreamId)
  const cachedEvent = useLiveQuery(
    async () => {
      if (!workspaceId || !sourceStreamId || !messageId) return null
      const events = await db.events
        .where("[workspaceId+streamId+eventType]")
        .equals([workspaceId, sourceStreamId, "message_created"])
        .filter((e) => (e.payload as { messageId?: string })?.messageId === messageId)
        .toArray()
      return events[0] ?? null
    },
    [workspaceId, messageId, sourceStreamId],
    null
  )

  const resolved = useMemo<SharedMessageSource | null>(() => {
    if (hydrated) {
      if (hydrated.state === "deleted") return { status: "deleted" }
      if (hydrated.state === "missing") return { status: "missing" }
      if (hydrated.state === "private") {
        return {
          status: "private",
          sourceStreamKind: hydrated.sourceStreamKind,
          sourceVisibility: hydrated.sourceVisibility,
        }
      }
      if (hydrated.state === "truncated") {
        return {
          status: "truncated",
          streamId: hydrated.streamId,
          messageId: hydrated.messageId,
        }
      }
      if (hydrated.state === "ok") {
        return {
          status: "resolved",
          contentMarkdown: hydrated.contentMarkdown,
          authorId: hydrated.authorId,
          actorType: hydrated.authorType,
          authorName: hydrated.authorName ?? undefined,
          editedAt: hydrated.editedAt,
          attachments: hydrated.range ? [] : hydrated.attachments,
          version: hydrated.version ?? null,
          currentRevision: hydrated.currentRevision ?? null,
          range: hydrated.range ?? null,
          sourceReadable: hydrated.sourceReadable === true || canOpenSourceStream,
        }
      }
    }

    if (cachedEvent) {
      const payload = cachedEvent.payload as {
        contentMarkdown?: string
        contentJson?: JSONContent
        attachments?: AttachmentSummary[]
        revision?: number
        deletedAt?: string
      } | null
      if (payload?.deletedAt) return { status: "deleted" }
      if (version !== null && payload?.revision !== version) return null
      if (payload?.contentMarkdown && cachedEvent.actorId && cachedEvent.actorType) {
        const currentRevision = payload.revision ?? null
        const authorName = findActorName(cachedEvent.actorId, cachedEvent.actorType) ?? undefined
        if (range) {
          if (!payload.contentJson || !isRangeValid(payload.contentJson, range)) return null
          return {
            status: "resolved",
            contentMarkdown: serializeToMarkdown(sliceContent(payload.contentJson, range.from, range.to)),
            authorId: cachedEvent.actorId,
            actorType: cachedEvent.actorType,
            authorName,
            editedAt: null,
            attachments: [],
            version,
            currentRevision,
            range,
            sourceReadable: canOpenSourceStream,
          }
        }
        return {
          status: "resolved",
          contentMarkdown: payload.contentMarkdown,
          authorId: cachedEvent.actorId,
          actorType: cachedEvent.actorType,
          authorName,
          editedAt: null,
          attachments: payload.attachments,
          version,
          currentRevision,
          range: null,
          sourceReadable: canOpenSourceStream,
        }
      }
      return { status: "missing" }
    }

    return null
  }, [hydrated, cachedEvent, version, range, findActorName, canOpenSourceStream])

  const [showSkeleton, setShowSkeleton] = useState(false)

  useEffect(() => {
    setShowSkeleton(false)
  }, [messageId, sourceStreamId, version, range])

  useEffect(() => {
    if (resolved) {
      setShowSkeleton(false)
      return
    }
    const timer = setTimeout(() => setShowSkeleton(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [resolved])

  if (resolved) return resolved
  return { status: "pending", showSkeleton }
}
