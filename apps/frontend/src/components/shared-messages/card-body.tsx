import type { ReactNode } from "react"
import { Link, useParams } from "react-router-dom"
import { cn } from "@/lib/utils"
import { Skeleton } from "@/components/ui/skeleton"
import { MarkdownContent, AttachmentProvider } from "@/components/ui/markdown-content"
import { AttachmentList } from "@/components/timeline/attachment-list"
import { type SharedMessageSource } from "@/hooks/use-shared-message-source"
import { streamFallbackLabel } from "@/lib/streams"
import { VISIBILITY_LABELS } from "@/lib/stream-visuals"
import { SourceJumpLink } from "./source-jump-link"
import { useCanOpenStream } from "@/hooks/use-can-open-stream"
import { Visibilities, type StreamType, type Visibility } from "@threahq/types"

export function SharedMessageCardBody({
  source,
  fallbackAuthor,
  sourceHref,
  linkHead = false,
}: {
  source: SharedMessageSource
  fallbackAuthor: string
  sourceHref?: string
  linkHead?: boolean
}) {
  const { workspaceId } = useParams<{ workspaceId: string }>()

  if (source.status === "deleted") {
    return (
      <>
        <AuthorLabel name={fallbackAuthor || "—"} />
        <p className="mt-0.5 italic text-muted-foreground">Message deleted by author</p>
      </>
    )
  }

  if (source.status === "missing") {
    return (
      <>
        <AuthorLabel name={fallbackAuthor || "—"} />
        <p className="mt-0.5 italic text-muted-foreground">Message no longer available</p>
      </>
    )
  }

  if (source.status === "private") {
    return <PrivatePlaceholder kind={source.sourceStreamKind} visibility={source.sourceVisibility} />
  }

  if (source.status === "truncated") {
    return <TruncatedPlaceholder streamId={source.streamId} messageId={source.messageId} />
  }

  if (source.status === "pending") {
    return (
      <>
        <AuthorLabel name={fallbackAuthor || "—"} />
        {source.showSkeleton ? <Skeleton className="mt-1 h-3 w-48" /> : <p className="mt-0.5 h-3" aria-hidden="true" />}
      </>
    )
  }

  const href = source.sourceReadable ? sourceHref : undefined
  const attachments = source.range ? [] : (source.attachments ?? [])
  const editedSince =
    source.version != null && source.currentRevision != null && source.currentRevision > source.version
  const hasAttachments = workspaceId !== undefined && attachments.length > 0
  const body = (
    <div className="mt-0.5">
      <MarkdownContent content={source.contentMarkdown} className="text-sm leading-relaxed" />
    </div>
  )
  return (
    <>
      <AuthorLabel
        name={source.authorName || fallbackAuthor || "—"}
        trailing={
          <>
            {editedSince && <EditedSinceMarker href={href} />}
            {linkHead && href && <SourceJumpLink href={href} label="Open shared message" className="ml-auto" />}
          </>
        }
      />
      {hasAttachments ? (
        <AttachmentProvider
          workspaceId={workspaceId}
          attachments={attachments}
          contentMarkdown={source.contentMarkdown}
        >
          {body}
          <AttachmentList attachments={attachments} workspaceId={workspaceId} />
        </AttachmentProvider>
      ) : (
        body
      )}
    </>
  )
}

function AuthorLabel({ name, trailing }: { name: string; trailing?: ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <span className="min-w-0 truncate text-xs font-medium text-foreground/80">{name}</span>
      {trailing}
    </span>
  )
}

function EditedSinceMarker({ href }: { href?: string }) {
  const className = "-my-1 shrink-0 rounded-inline px-1.5 py-1 text-[11px] text-muted-foreground"
  if (!href) return <span className={className}>Edited since</span>
  return (
    <Link to={href} className={cn(className, "underline underline-offset-2 hover:text-foreground")}>
      Edited since
    </Link>
  )
}

function PrivatePlaceholder({ kind, visibility }: { kind: StreamType; visibility: Visibility }) {
  const noun = streamFallbackLabel(kind, "noun")
  const source =
    visibility === Visibilities.GUEST_PUBLIC
      ? `${noun} ${VISIBILITY_LABELS.guest_public.toLowerCase()}`
      : `${VISIBILITY_LABELS[visibility].toLowerCase()} ${noun}`
  return (
    <>
      <AuthorLabel name="Private message" />
      <p className="mt-0.5 italic text-muted-foreground">
        This message references content you don't have access to in a {source}.
      </p>
    </>
  )
}

function TruncatedPlaceholder({ streamId, messageId }: { streamId: string; messageId: string }) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const canOpenSource = useCanOpenStream(workspaceId, streamId)
  return (
    <>
      <AuthorLabel name="Nested share" />
      <p className="mt-0.5 italic text-muted-foreground">
        This message references a deeper share
        {workspaceId && canOpenSource ? (
          <>
            {" — "}
            <Link
              to={`/w/${workspaceId}/s/${streamId}?m=${messageId}`}
              className="underline underline-offset-2 hover:text-foreground"
            >
              open in source stream
            </Link>
          </>
        ) : null}
        .
      </p>
    </>
  )
}
