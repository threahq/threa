import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { BoardFeed } from "./board-feed"
import { useFloatingComposerAnchor } from "@/components/composer"
import { StreamComposer, type StreamComposerStream } from "@/components/timeline/stream-composer"
import { useEffectiveArchived, useLandJoinedMembership, useWorkspaceUserId } from "@/hooks"
import { streamBoardSelection } from "@/lib/board/stream-view"
import { useStreamViewHref } from "./stream-view-switch"
import { useWorkspaceStream, useWorkspaceStreamMembership, type CachedStream } from "@/stores/workspace-store"

const SENT_NOTICE_MS = 6000

const pickComposerStream = (
  row: CachedStream
): StreamComposerStream & { id: string; parentStreamId: string | null } => ({
  id: row.id,
  type: row.type,
  visibility: row.visibility,
  archivedAt: row.archivedAt,
  disconnectedAt: row.disconnectedAt,
  parentStreamId: row.parentStreamId,
  rootStreamId: row.rootStreamId,
  slug: row.slug,
  displayName: row.displayName,
  originWorkspaceId: row.originWorkspaceId,
})

interface StreamBoardViewProps {
  workspaceId: string
  streamId: string
  autoFocus: boolean
}

export function StreamBoardView({ workspaceId, streamId, autoFocus }: StreamBoardViewProps) {
  const selection = useMemo(() => streamBoardSelection(streamId), [streamId])
  return (
    <div className="flex h-full flex-col">
      <BoardFeed workspaceId={workspaceId} selection={selection} surface="stream">
        <BoardStreamComposer workspaceId={workspaceId} streamId={streamId} autoFocus={autoFocus} />
      </BoardFeed>
    </div>
  )
}

function BoardStreamComposer({ workspaceId, streamId, autoFocus }: StreamBoardViewProps) {
  const anchor = useFloatingComposerAnchor()
  const stream = useWorkspaceStream(workspaceId, streamId, pickComposerStream)
  const userId = useWorkspaceUserId(workspaceId)
  const membership = useWorkspaceStreamMembership(workspaceId, streamId, userId)
  const { ancestorArchived } = useEffectiveArchived({ workspaceId, stream, fallbackArchived: null })
  const landJoinedMembership = useLandJoinedMembership(workspaceId)

  const [sent, setSent] = useState(false)
  const sentTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(sentTimerRef.current), [])
  const handleSent = useCallback(() => {
    setSent(true)
    clearTimeout(sentTimerRef.current)
    sentTimerRef.current = setTimeout(() => setSent(false), SENT_NOTICE_MS)
  }, [])

  return (
    <div className={anchor?.claimantId ? "hidden" : undefined}>
      <SentNotice streamId={streamId} sent={sent} />
      <StreamComposer
        workspaceId={workspaceId}
        streamId={streamId}
        stream={stream}
        isMember={membership !== undefined}
        membershipResolved={userId !== null}
        ancestorArchived={ancestorArchived}
        onJoined={(joined) => void landJoinedMembership(joined)}
        autoFocus={autoFocus}
        onSent={handleSent}
      />
    </div>
  )
}

function SentNotice({ streamId, sent }: { streamId: string; sent: boolean }) {
  const timelineHref = useStreamViewHref(streamId, false)("timeline")
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-x-0 bottom-[var(--composer-height,0px)] z-30 flex justify-center px-4"
    >
      {sent && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-full border bg-background px-4 py-1.5 text-sm shadow-sm">
          <span className="text-muted-foreground">Sent to the timeline</span>
          <Link
            to={timelineHref}
            replace
            className="inline-flex min-h-8 items-center font-medium text-primary hover:underline [@media(pointer:coarse)]:min-h-10"
          >
            View in Timeline
          </Link>
        </div>
      )}
    </div>
  )
}
