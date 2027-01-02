import { useState, type MouseEvent } from "react"
import { Link, useNavigate } from "react-router-dom"
import { StreamTypes } from "@threahq/types"
import {
  CornerDownRight,
  OpenExternalIcon,
  Film,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Github,
  Globe,
  Image,
  Link2,
  Play,
  SquareTerminal,
  Timer,
  ThreadIcon,
} from "@/components/icons"
import { attachmentContentUrl } from "@/api"
import { useDocHref } from "@/components/docs/use-doc-href"
import { useLiveDocTitle } from "@/components/docs/use-live-doc-title"
import { streamFallbackLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { HighlightedText } from "@/components/search/highlight"
import { CATEGORY_META } from "@/components/attachment-explorer/category"
import { useFormattedDate } from "@/hooks"
import { formatFileSize } from "@/lib/file-size"
import { getKnowledgeConfig } from "@/lib/memo-display"
import { DELEGATION_STATUS_LABEL, DELEGATION_TERMINAL, delegationRunState } from "@/lib/delegation-display"
import { FOLLOW_UP_STATUS_LABEL, FOLLOW_UP_TERMINAL, followUpRunState } from "@/lib/follow-up-display"
import { RunStateIcon } from "@/components/run-state-icon"
import { cn } from "@/lib/utils"
import { resolveInternalAppPath } from "@/lib/internal-url"
import { giphyGalleryId } from "@/components/gallery/giphy-gallery-id"
import { documentViewer } from "@/lib/attachment-kind"
import { isRenderableMediaItem } from "./stream-gallery-items"
import { useLiveThread } from "./use-live-thread"
import { AgentActivityDot } from "@/components/layout/sidebar/stream-item"
import { UnreadBadge } from "@/components/unread-badge"
import {
  colorWithAlpha,
  PR_STATE_LABELS,
  prStateColor,
  StateLabel,
} from "@/components/timeline/link-preview-primitives"
import type { ContextItem, LinkContextItem, MediaContextItem, PullRequestContextItem } from "@/lib/stream-context/types"

const DocGlyph = STREAM_ICONS[StreamTypes.DOC]

interface StreamContextRowProps {
  workspaceId: string
  item: ContextItem
  onJumpToMessage: (messageId: string) => void
  onOpenThread: (threadId: string) => void
  onOpenMemo: (memoId: string) => void
  onOpenGallery: (key: string) => void
  searchTerms?: string[]
}

function prettyHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

function MediaThumb({ workspaceId, item }: { workspaceId: string; item: MediaContextItem }) {
  const [failed, setFailed] = useState(false)
  const src =
    item.giphyUrl ??
    (item.attachmentId && isRenderableMediaItem(item)
      ? attachmentContentUrl(workspaceId, item.attachmentId, { variant: "thumbnail" })
      : null)

  if (!src || failed) {
    const Icon = item.mediaKind === "video" ? Film : Image
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-muted text-muted-foreground">
        <Icon className="size-4" />
      </div>
    )
  }

  return (
    <div className="relative size-10 shrink-0 overflow-hidden rounded-control bg-muted">
      <img src={src} alt="" loading="lazy" className="size-full object-cover" onError={() => setFailed(true)} />
      {item.mediaKind === "video" && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/25">
          <Play className="size-4 fill-white text-white" />
        </div>
      )}
      {item.mediaKind === "gif" && (
        <span className="absolute bottom-0.5 right-0.5 rounded-inline bg-black/60 px-1 text-[9px] font-semibold leading-tight text-white">
          GIF
        </span>
      )}
    </div>
  )
}

function LinkLeading({ item }: { item: LinkContextItem }) {
  const [failed, setFailed] = useState(false)
  if (item.previewKind === "github") {
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-muted text-foreground">
        <Github className="size-4" />
      </div>
    )
  }
  if (item.faviconUrl && !failed) {
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-muted">
        <img
          src={item.faviconUrl}
          alt=""
          loading="lazy"
          className="size-4 rounded-inline"
          onError={() => setFailed(true)}
        />
      </div>
    )
  }
  return (
    <div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-muted text-muted-foreground">
      {item.previewKind === "generic" ? <Globe className="size-4" /> : <Link2 className="size-4" />}
    </div>
  )
}

const PR_STATE_ICONS = { open: GitPullRequest, merged: GitMerge, closed: GitPullRequestClosed } as const

function PullRequestLeading({ item }: { item: PullRequestContextItem }) {
  if (!item.state) {
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-muted text-muted-foreground">
        <GitPullRequest className="size-4" />
      </div>
    )
  }
  const color = prStateColor(item.state)
  const Icon = PR_STATE_ICONS[item.state]
  return (
    <div
      className="flex size-10 shrink-0 items-center justify-center rounded-control"
      style={{ backgroundColor: colorWithAlpha(color, 0.14), color }}
    >
      <Icon className="size-4" />
    </div>
  )
}

export function StreamContextRow({
  workspaceId,
  item,
  onJumpToMessage,
  onOpenThread,
  onOpenMemo,
  onOpenGallery,
  searchTerms = [],
}: StreamContextRowProps) {
  const navigate = useNavigate()
  const { formatRelative } = useFormattedDate()
  const time = formatRelative(new Date(item.createdAt), undefined, { terse: true })
  const liveThread = useLiveThread(workspaceId, item.category === "thread" ? item.threadId : null)
  const docId = item.category === "doc" ? item.docId : undefined
  const docHref = useDocHref(workspaceId, docId)
  const { label: docLabel } = useLiveDocTitle(
    workspaceId,
    docId,
    (item.category === "doc" && item.title) || streamFallbackLabel(StreamTypes.DOC, "generic")
  )

  let leading: React.ReactNode
  let primaryText: string
  let secondaryParts: string[] = []
  let secondaryTime: string | null = null
  let unreadCount = 0
  let badge: React.ReactNode = null
  let primaryAction: React.ReactNode
  let jumpTarget: string | null = item.sourceMessageId
  let galleryKey: string | null = null
  let opensExternally = false

  switch (item.category) {
    case "pull_request": {
      const reference = `${item.owner}/${item.repo}#${item.number}`
      leading = <PullRequestLeading item={item} />
      primaryText = item.title ?? reference
      secondaryParts = [item.title ? reference : item.snippet || reference]
      if (item.refCount > 1) secondaryParts.push(`${item.refCount}×`)
      if (item.state) {
        badge = <StateLabel color={prStateColor(item.state)}>{PR_STATE_LABELS[item.state]}</StateLabel>
      }
      opensExternally = true
      primaryAction = (
        <a
          href={item.url}
          target="_blank"
          rel="noreferrer noopener"
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open {primaryText}</span>
        </a>
      )
      break
    }
    case "link": {
      leading = <LinkLeading item={item} />
      primaryText = item.title ?? prettyHost(item.url)
      secondaryParts = [item.title ? prettyHost(item.url) : item.snippet || prettyHost(item.url)]
      if (item.refCount > 1) secondaryParts.push(`${item.refCount}×`)
      if (item.badge) {
        badge = <span className="shrink-0 text-xs text-muted-foreground">{item.badge}</span>
      }
      const internalPath = resolveInternalAppPath(item.url)
      opensExternally = internalPath == null
      primaryAction = internalPath ? (
        <a
          href={internalPath}
          onClick={(e: MouseEvent<HTMLAnchorElement>) => {
            if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
            e.preventDefault()
            navigate(internalPath)
          }}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open {primaryText}</span>
        </a>
      ) : (
        <a
          href={item.url}
          target="_blank"
          rel="noreferrer noopener"
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open {primaryText}</span>
        </a>
      )
      break
    }
    case "media": {
      leading = <MediaThumb workspaceId={workspaceId} item={item} />
      primaryText = item.filename
      const mediaLabel = { image: "Image", gif: "GIF", video: "Video" }[item.mediaKind]
      secondaryParts = [item.snippet || mediaLabel]
      if (isRenderableMediaItem(item)) {
        galleryKey = item.attachmentId ?? (item.giphyUrl ? giphyGalleryId(item.giphyUrl) : null)
      }
      const mediaKey = galleryKey
      primaryAction = mediaKey ? (
        <button
          type="button"
          onClick={() => onOpenGallery(mediaKey)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open {primaryText}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => item.sourceMessageId && onJumpToMessage(item.sourceMessageId)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Go to message with {primaryText}</span>
        </button>
      )
      break
    }
    case "file": {
      const meta = CATEGORY_META[item.fileCategory]
      const Icon = meta.icon
      leading = (
        <div className="flex size-10 shrink-0 items-center justify-center text-muted-foreground">
          <Icon className="size-4" />
        </div>
      )
      primaryText = item.filename
      secondaryParts = [formatFileSize(item.sizeBytes)]
      const previewable = documentViewer(item) != null
      galleryKey = previewable ? item.attachmentId : null
      const fileKey = galleryKey
      primaryAction = fileKey ? (
        <button
          type="button"
          onClick={() => onOpenGallery(fileKey)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open {primaryText}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => item.sourceMessageId && onJumpToMessage(item.sourceMessageId)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Go to message with {primaryText}</span>
        </button>
      )
      break
    }
    case "memo": {
      const config = getKnowledgeConfig(item.knowledgeType)
      const Icon = config.icon
      leading = (
        <div className={cn("flex size-10 shrink-0 items-center justify-center", config.className)}>
          <Icon className="size-4" />
        </div>
      )
      primaryText = item.title
      secondaryParts = [config.label, "Memory"]
      primaryAction = (
        <button
          type="button"
          onClick={() => onOpenMemo(item.memoId)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open memory {primaryText}</span>
        </button>
      )
      break
    }
    case "delegation": {
      const terminal = DELEGATION_TERMINAL.has(item.status)
      leading = (
        <div
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-control",
            terminal ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary"
          )}
        >
          <SquareTerminal className="size-4" />
        </div>
      )
      primaryText = item.title
      badge = <RunStateIcon state={delegationRunState(item.status)} label={DELEGATION_STATUS_LABEL[item.status]} />
      secondaryParts = [item.claimedByLabel, item.statusNote].filter((part): part is string => !!part)
      if (secondaryParts.length === 0) secondaryParts = ["Delegated task"]
      const cardTarget = item.sourceMessageId
      jumpTarget = null
      primaryAction = cardTarget ? (
        <button
          type="button"
          onClick={() => onJumpToMessage(cardTarget)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Go to delegation {primaryText}</span>
        </button>
      ) : null
      break
    }
    case "follow_up": {
      const terminal = FOLLOW_UP_TERMINAL.has(item.status)
      leading = (
        <div
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-control",
            terminal ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary"
          )}
        >
          <Timer className="size-4" />
        </div>
      )
      primaryText = item.note
      badge = <RunStateIcon state={followUpRunState(item.status)} label={FOLLOW_UP_STATUS_LABEL[item.status]} />
      secondaryParts = [item.scheduledFor ? formatRelative(new Date(item.scheduledFor)) : "Follow-up"]
      const followUpTarget = item.sourceMessageId
      jumpTarget = null
      primaryAction = followUpTarget ? (
        <button
          type="button"
          onClick={() => onJumpToMessage(followUpTarget)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Go to follow-up {primaryText}</span>
        </button>
      ) : null
      break
    }
    case "thread": {
      leading = (
        <div className="relative flex size-10 shrink-0 items-center justify-center rounded-control bg-primary/10 text-primary">
          <ThreadIcon className="size-4" />
          {liveThread?.agentActive && <AgentActivityDot />}
        </div>
      )
      primaryText = liveThread?.name ?? item.snippet
      const replyCount = liveThread?.replyCount ?? item.replyCount
      const replies = `${replyCount} repl${replyCount === 1 ? "y" : "ies"}`
      const latest = liveThread?.latest?.line ?? item.lastReplyPreview
      secondaryParts = latest ? [replies, latest] : [replies]
      if (liveThread?.latest) {
        secondaryTime = formatRelative(new Date(liveThread.latest.createdAt), undefined, { terse: true })
      }
      unreadCount = liveThread?.unreadCount ?? 0
      jumpTarget = null
      primaryAction = (
        <button
          type="button"
          onClick={() => onOpenThread(item.threadId)}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open thread</span>
        </button>
      )
      break
    }
    case "doc": {
      leading = (
        <div className="flex size-10 shrink-0 items-center justify-center rounded-control bg-primary/10 text-primary">
          <DocGlyph className="size-4" />
        </div>
      )
      primaryText = docLabel
      secondaryParts = [item.snippet || "Doc"]
      if (item.refCount > 1) secondaryParts.push(`${item.refCount}×`)
      primaryAction = docHref && (
        <Link
          to={docHref}
          className="absolute inset-0 z-10 rounded-control focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">Open doc {primaryText}</span>
        </Link>
      )
      break
    }
  }

  const showJump =
    (item.category === "link" || item.category === "pull_request" || item.category === "doc" || galleryKey != null) &&
    jumpTarget != null

  return (
    <div className="group relative flex gap-3">
      <div className="flex w-12 shrink-0 justify-center">
        <div className="mt-2 rounded-control ring-4 ring-background">{leading}</div>
      </div>
      <div className="relative min-w-0 flex-1 rounded-control py-2 pr-2 transition-colors group-hover:bg-row-hover">
        {primaryAction}
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {badge}
              <span className="truncate text-sm font-medium leading-snug">
                <HighlightedText text={primaryText} terms={searchTerms} matchAnywhere />
              </span>
              <UnreadBadge count={unreadCount} className="shrink-0 text-[11px]" />
              {opensExternally && <OpenExternalIcon className="size-3 shrink-0 text-muted-foreground/70" aria-hidden />}
            </div>
            {secondaryParts.length > 0 && (
              <p className="mt-0.5 flex gap-3 text-xs text-muted-foreground">
                {secondaryParts.map((part, index) => (
                  <span key={index} className="min-w-0 truncate">
                    <HighlightedText text={part} terms={searchTerms} matchAnywhere />
                  </span>
                ))}
                {secondaryTime && <span className="shrink-0 tabular-nums">{secondaryTime}</span>}
              </p>
            )}
          </div>
          <span className="pointer-events-none shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground">
            {time}
          </span>
          {showJump && (
            <button
              type="button"
              onClick={() => jumpTarget && onJumpToMessage(jumpTarget)}
              aria-label="Go to message"
              title="Go to message"
              className="relative z-20 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-control text-muted-foreground opacity-0 transition hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100"
            >
              <CornerDownRight className="size-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
