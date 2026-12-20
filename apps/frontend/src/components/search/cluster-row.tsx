import { type ReactNode } from "react"
import { Link } from "react-router-dom"
import { Archive, Brain, Loader2, MessagesSquare, Waypoints } from "lucide-react"
import type { SearchRefinement } from "@threahq/types"
import { RelativeTime } from "@/components/relative-time"
import { actorTypeFromId } from "@/hooks/use-actors"
import { cn } from "@/lib/utils"
import type { MemoExplorerResult, SearchCluster, SearchResultItem } from "@/api"
import { ResultRow } from "./result-row"
import { SearchRowMenu, useSearchRowMenu } from "./search-row-menu"
import type { SearchStreamLabels } from "./use-search-stream-labels"

const VISIBLE_HITS = 3
const VISIBLE_PARTICIPANTS = 3

export interface ClusterRowProps {
  workspaceId: string
  cluster: SearchCluster
  memos: MemoExplorerResult[]
  terms: string[]
  activeResultId: string | null
  exploreHref: string
  streamLabels: SearchStreamLabels
  getActorName: (id: string, type: SearchResultItem["authorType"]) => string
  showStreamLabel: boolean
  expanded: boolean
  onExpand: () => void
  onResultSelect: (result: SearchResultItem) => void
  onConversationSelect: (conversationId: string) => void
  onMemoSelect: (memoId: string) => void
  onRefine?: (refine: SearchRefinement) => void
}

export function ClusterRow({
  workspaceId,
  cluster,
  memos,
  terms,
  activeResultId,
  exploreHref,
  streamLabels,
  getActorName,
  showStreamLabel,
  expanded,
  onExpand,
  onResultSelect,
  onConversationSelect,
  onMemoSelect,
  onRefine,
}: ClusterRowProps) {
  const { conversation, hits } = cluster
  // Matching messages explain themselves; a topic-only card's message is its opening, not a match.
  const topicOnly = cluster.matchedVia.includes("topic") && !cluster.matchedVia.includes("message")
  const hasChips = topicOnly || memos.length > 0
  const visibleHits = expanded ? hits : hits.slice(0, VISIBLE_HITS)
  const hiddenCount = hits.length - visibleHits.length
  const label = streamLabels.label(cluster.streamId)
  const isResolving = streamLabels.isResolving(cluster.streamId)
  const isArchived = streamLabels.isArchived(cluster.streamId)

  const stray = !conversation && hits.length === 1 && !hasChips
  if (stray) {
    return (
      <ResultRow
        workspaceId={workspaceId}
        result={hits[0]!}
        terms={terms}
        isActive={hits[0]!.id === activeResultId}
        onResultSelect={onResultSelect}
        actorName={getActorName(hits[0]!.authorId, hits[0]!.authorType)}
        streamName={label}
        showStreamLabel={showStreamLabel}
        isResolving={isResolving}
        isArchived={isArchived}
        conversationId={null}
        onRefine={onRefine}
      />
    )
  }

  const streamName = (
    <>
      {isResolving ? (
        <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-label="Loading stream" />
      ) : (
        <span className="min-w-0 truncate" data-search-stream-label={cluster.streamId}>
          {label}
        </span>
      )}
      <span className="h-3 w-3 shrink-0">
        {isArchived && <Archive className="h-3 w-3 text-foreground" aria-label="Archived stream" role="img" />}
      </span>
    </>
  )
  // Scratchpad and aside conversations are never named, so the stream name is their title.
  const conversationTitle = conversation ? (conversation.topicSummary ?? conversation.summary) : null
  const streamAsTitle = showStreamLabel && conversation !== null && conversationTitle === null
  const streamLine =
    showStreamLabel && !streamAsTitle ? (
      <p className="flex h-3 items-center gap-1 text-[10px] leading-3 text-muted-foreground">{streamName}</p>
    ) : null

  const bareTop = !conversation && !streamLine

  return (
    <li
      data-search-cluster={conversation?.id ?? undefined}
      className="rounded-lg border border-border/50 bg-card [overflow-wrap:anywhere]"
    >
      {conversation ? (
        <ConversationHeader
          workspaceId={workspaceId}
          conversation={conversation}
          heading={
            conversationTitle ??
            (streamAsTitle ? <span className="inline-flex max-w-full items-center gap-1">{streamName}</span> : null)
          }
          title={conversationTitle ?? label}
          anchorMessageId={conversation.firstMessageId ?? hits[0]?.id ?? null}
          streamLine={streamLine}
          streamLabel={label}
          getActorName={getActorName}
          onSelect={onConversationSelect}
          onRefine={onRefine}
        />
      ) : (
        streamLine && <div className="px-3 pt-2">{streamLine}</div>
      )}

      {hasChips && (
        <div className={cn("flex flex-wrap items-center gap-1 px-3 pb-1.5", bareTop && "pt-2")}>
          {topicOnly && (
            <span className="inline-flex h-5 items-center gap-1 rounded-full border border-border/60 px-1.5 text-[10px] text-muted-foreground">
              <Waypoints className="h-3 w-3" aria-hidden="true" />
              Matched by topic
            </span>
          )}
          {memos.map((result) => (
            <MemoChip key={result.memo.id} result={result} exploreHref={exploreHref} onSelect={onMemoSelect} />
          ))}
        </div>
      )}

      {visibleHits.length > 0 && (
        <ul className={cn("flex flex-col gap-px px-1 pb-1", bareTop && !hasChips && "pt-1")}>
          {visibleHits.map((hit) => (
            <ResultRow
              key={hit.id}
              workspaceId={workspaceId}
              result={hit}
              terms={terms}
              isActive={hit.id === activeResultId}
              onResultSelect={onResultSelect}
              actorName={getActorName(hit.authorId, hit.authorType)}
              streamName={label}
              showStreamLabel={false}
              isResolving={false}
              isArchived={false}
              conversationId={conversation?.id ?? null}
              onRefine={onRefine}
            />
          ))}
        </ul>
      )}

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={onExpand}
          className="flex min-h-9 w-full items-center gap-1 px-3 text-left text-[11px] text-muted-foreground hover:text-foreground"
        >
          {hiddenCount} more in this conversation
        </button>
      )}
    </li>
  )
}

export function MemoChip({
  result,
  exploreHref,
  onSelect,
}: {
  result: MemoExplorerResult
  exploreHref: string
  onSelect: (memoId: string) => void
}) {
  return (
    <Link
      to={`${exploreHref}&memo=${result.memo.id}`}
      onClick={() => onSelect(result.memo.id)}
      data-search-memo-id={result.memo.id}
      title={result.memo.title}
      className="inline-flex h-5 max-w-full items-center gap-1 rounded-full border border-border/60 px-1.5 text-[10px] text-muted-foreground transition-colors hover:border-border hover:text-foreground"
    >
      <Brain className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{result.memo.title}</span>
    </Link>
  )
}

function ConversationHeader({
  workspaceId,
  conversation,
  heading,
  title,
  anchorMessageId,
  streamLine,
  streamLabel,
  getActorName,
  onSelect,
  onRefine,
}: {
  workspaceId: string
  conversation: NonNullable<SearchCluster["conversation"]>
  heading: ReactNode
  title: string
  anchorMessageId: string | null
  streamLine: ReactNode
  streamLabel: string
  getActorName: ClusterRowProps["getActorName"]
  onSelect: (conversationId: string) => void
  onRefine?: (refine: SearchRefinement) => void
}) {
  const names = conversation.participantIds
    .slice(0, VISIBLE_PARTICIPANTS)
    .map((id) => getActorName(id, actorTypeFromId(id)))
  const extra = conversation.participantIds.length - names.length
  const menu = useSearchRowMenu()
  const openHref = `/w/${workspaceId}/s/${conversation.streamId}${anchorMessageId ? `?m=${anchorMessageId}` : ""}`

  return (
    <div className="reveal-host relative" {...menu.rowHandlers}>
      <Link
        to={openHref}
        onClick={() => onSelect(conversation.id)}
        data-search-conversation-id={conversation.id}
        aria-label={heading ? undefined : title}
        className="block min-w-0 rounded-t-lg pb-1.5 pl-3 pr-8 pt-2 transition-colors hover:bg-muted/60"
      >
        {streamLine}
        {heading && (
          <h3 className="mt-0.5 text-[13px] font-semibold leading-snug text-foreground line-clamp-2">{heading}</h3>
        )}
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground/70">
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
            <MessagesSquare className="h-2.5 w-2.5" aria-hidden="true" />
            {conversation.messageCount} {conversation.messageCount === 1 ? "message" : "messages"}
          </span>
          {names.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 truncate">
                {names.join(", ")}
                {extra > 0 && ` +${extra}`}
              </span>
            </>
          )}
          {conversation.lastMessageAt && (
            <RelativeTime date={conversation.lastMessageAt} className="ml-auto shrink-0 tabular-nums" terse />
          )}
        </p>
      </Link>
      <SearchRowMenu
        className="right-1.5 top-1.5"
        state={menu}
        target={{
          workspaceId,
          title,
          openHref,
          openLabel: "Open conversation",
          streamId: conversation.streamId,
          streamLabel,
          messageId: anchorMessageId,
          conversationId: conversation.id,
          onRefine,
        }}
      />
    </div>
  )
}
