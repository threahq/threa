import { useCallback, useMemo, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { ChevronRight, EditIcon, Tag } from "@/components/icons"
import { Button, buttonVariants } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { PagePaneHeader } from "@/components/panes"
import { LabelGlyph } from "@/components/labels/label-chip"
import { LabelEditForm } from "@/components/labels/label-edit-form"
import { MessageItem } from "@/components/message/message-item"
import { cn } from "@/lib/utils"
import { stripMarkdownToInline } from "@/lib/markdown"
import { truncateContent } from "@/components/layout/sidebar/utils"
import { resolveStreamName, streamFallbackLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { formatRelativeTime } from "@/lib/dates"
import {
  useActors,
  useLabelMessages,
  useLabelStreams,
  useLabelsSync,
  useWorkspaceUserId,
  type CachedLabel,
} from "@/hooks"
import {
  useWorkspaceDmPeers,
  useWorkspaceLabels,
  useWorkspaceStreams,
  useWorkspaceUsers,
  type CachedStream,
} from "@/stores/workspace-store"
import { StreamTypes, type LabeledMessage, type StreamType } from "@threahq/types"
import { RULED_ROWS } from "@/components/ui/ruled-rows"

export function LabelDetailPage() {
  const { workspaceId, labelId } = useParams<{ workspaceId: string; labelId: string }>()

  if (!workspaceId || !labelId) return null

  return <LabelDetailPageInner workspaceId={workspaceId} labelId={labelId} />
}

function LabelDetailPageInner({ workspaceId, labelId }: { workspaceId: string; labelId: string }) {
  const labelsQuery = useLabelsSync(workspaceId)
  const labels = useWorkspaceLabels(workspaceId)
  const label = useMemo(() => labels.find((l) => l.id === labelId && !l.archivedAt) ?? null, [labels, labelId])
  const streams = useLabelStreams(workspaceId, labelId)
  const messagesQuery = useLabelMessages(workspaceId, labelId)
  const messages = messagesQuery.data ?? []
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const workspaceStreams = useWorkspaceStreams(workspaceId)
  const currentUserId = useWorkspaceUserId(workspaceId)
  const { getActorName } = useActors(workspaceId)
  const [editOpen, setEditOpen] = useState(false)
  const canEdit = !!label && label.creatorUserId === currentUserId

  const namedStreams = useMemo(
    () => streams.map((stream) => ({ stream, name: resolveStreamName(stream.id, { streams, users, dmPeers }) })),
    [streams, users, dmPeers]
  )
  const docs = namedStreams.filter(({ stream }) => stream.type === StreamTypes.DOC)
  const messageStreams = namedStreams.filter(({ stream }) => stream.type !== StreamTypes.DOC)

  const resolveMessageStream = useCallback(
    (messageStreamId: string): { name: string; type: StreamType } => {
      const stream = workspaceStreams.find((s) => s.id === messageStreamId)
      const type: StreamType = stream?.type ?? "channel"
      const name =
        resolveStreamName(messageStreamId, { streams: workspaceStreams, users, dmPeers }, "breadcrumb") ??
        streamFallbackLabel(type, "breadcrumb")
      return { name, type }
    },
    [workspaceStreams, users, dmPeers]
  )

  let body: React.ReactNode
  if (!label && !labelsQuery.isFetched) {
    body = <LoadingState />
  } else if (!label) {
    body = <NotFound workspaceId={workspaceId} />
  } else {
    body = (
      <>
        <LabelHero
          label={label}
          streamCount={messageStreams.length}
          docCount={docs.length}
          messageCount={messagesQuery.isFetched ? messages.length : null}
          canEdit={canEdit}
          onEdit={() => setEditOpen(true)}
        />
        {canEdit && (
          <ResponsiveDialog open={editOpen} onOpenChange={setEditOpen} disableSnapPoints>
            <ResponsiveDialogContent
              desktopClassName="sm:max-w-lg p-0 gap-0"
              drawerClassName="flex max-h-[92dvh] flex-col gap-0"
            >
              <ResponsiveDialogHeader className="px-4 py-4 sm:px-6 sm:py-5">
                <ResponsiveDialogTitle>Edit label</ResponsiveDialogTitle>
                <ResponsiveDialogDescription className="sr-only">
                  Edit this label's name, color, emoji, and description.
                </ResponsiveDialogDescription>
              </ResponsiveDialogHeader>
              <ResponsiveDialogBody className="py-4">
                <LabelEditForm
                  workspaceId={workspaceId}
                  label={label}
                  onDone={() => setEditOpen(false)}
                  variant="dialog"
                />
              </ResponsiveDialogBody>
            </ResponsiveDialogContent>
          </ResponsiveDialog>
        )}
        <div className="mt-8 grid grid-cols-[repeat(auto-fill,minmax(min(100%,max(22rem,calc((100%_-_1.5rem)/2))),1fr))] gap-6">
          <div className="space-y-6">
            {(messageStreams.length > 0 || docs.length === 0) && (
              <section>
                <SectionHeading>Streams</SectionHeading>
                {messageStreams.length === 0 ? (
                  <EmptyStreams />
                ) : (
                  <StreamRows workspaceId={workspaceId} rows={messageStreams} />
                )}
              </section>
            )}
            {docs.length > 0 && (
              <section>
                <SectionHeading>Docs</SectionHeading>
                <StreamRows workspaceId={workspaceId} rows={docs} />
              </section>
            )}
          </div>
          <section>
            <SectionHeading>Messages</SectionHeading>
            <MessagesSection
              workspaceId={workspaceId}
              messages={messages}
              isLoading={messagesQuery.isLoading}
              getActorName={getActorName}
              currentUserId={currentUserId}
              resolveMessageStream={resolveMessageStream}
            />
          </section>
        </div>
      </>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <PagePaneHeader
        workspaceId={workspaceId}
        back={{ to: `/w/${workspaceId}/labels`, label: "Back to labels" }}
        icon={
          label ? (
            <LabelGlyph label={label} className="h-5 w-5 text-sm" fallback="tag" />
          ) : (
            <Tag className="h-5 w-5 shrink-0 text-muted-foreground" />
          )
        }
        title={label?.name ?? "Label"}
      />

      <ScrollArea className="flex-1 [&>div>div]:!block [&>div>div]:!w-full">
        <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-8">{body}</main>
      </ScrollArea>
    </div>
  )
}

function countLabel(count: number, noun: string): string {
  if (count === 0) return `No ${noun}s yet`
  return `${count} ${count === 1 ? noun : `${noun}s`}`
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2.5 text-sm font-medium">{children}</h2>
}

function LabelHero({
  label,
  streamCount,
  docCount,
  messageCount,
  canEdit,
  onEdit,
}: {
  label: CachedLabel
  streamCount: number
  docCount: number
  messageCount: number | null
  canEdit: boolean
  onEdit: () => void
}) {
  const counts: string[] = []
  if (streamCount > 0 || docCount === 0) counts.push(countLabel(streamCount, "stream"))
  if (docCount > 0) counts.push(countLabel(docCount, "doc"))
  if (messageCount !== null) counts.push(countLabel(messageCount, "message"))
  return (
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <h2 className="flex min-w-0 items-center gap-2 text-xl font-semibold leading-tight">
          <LabelGlyph label={label} className="h-5 w-5 text-sm" />
          <span className="truncate">{label.name}</span>
        </h2>
        <div className="mt-1.5 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          {counts.map((count) => (
            <span key={count}>{count}</span>
          ))}
        </div>
        {label.description && (
          <p className="mt-3 max-w-prose text-sm leading-relaxed text-foreground/80">
            {stripMarkdownToInline(label.description)}
          </p>
        )}
      </div>
      {canEdit && (
        <Button variant="outline" className="shrink-0 gap-1.5 px-2.5 text-xs" onClick={onEdit}>
          <EditIcon className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Edit</span>
        </Button>
      )}
    </div>
  )
}

interface NamedStream {
  stream: CachedStream
  name: string | null
}

function StreamRows({ workspaceId, rows }: { workspaceId: string; rows: NamedStream[] }) {
  return (
    <ul className={RULED_ROWS}>
      {rows.map(({ stream, name }) => (
        <li key={stream.id} className="py-1">
          <StreamRow workspaceId={workspaceId} stream={stream} name={name} />
        </li>
      ))}
    </ul>
  )
}

function StreamRow({ workspaceId, stream, name }: NamedStream & { workspaceId: string }) {
  const Icon = STREAM_ICONS[stream.type] ?? Tag
  const preview = stream.lastMessagePreview
  const activityAt = preview?.createdAt ?? stream.createdAt
  return (
    <Link
      to={`/w/${workspaceId}/s/${stream.id}`}
      className="group -mx-2 flex items-center gap-3 rounded-control px-2 py-2 transition-colors hover:bg-row-hover"
    >
      <span className="shrink-0 text-muted-foreground" aria-hidden>
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{name ?? streamFallbackLabel(stream.type, "generic")}</span>
          <time className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
            {formatRelativeTime(new Date(activityAt), undefined, undefined, { terse: true })}
          </time>
        </div>
        {preview && (
          <p className="mt-0.5 truncate text-sm text-muted-foreground">{truncateContent(preview.content, 120)}</p>
        )}
      </div>
      <ChevronRight
        className="h-4 w-4 shrink-0 text-transparent transition-colors group-hover:text-muted-foreground/60"
        aria-hidden
      />
    </Link>
  )
}

function LoadingState() {
  return (
    <div className="animate-pulse">
      <div className="space-y-2 pt-1">
        <div className="h-4 w-40 rounded-inline bg-muted" />
        <div className="h-3 w-24 rounded-inline bg-muted" />
      </div>
      <div className={cn("mt-8", RULED_ROWS)}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3 py-3">
            <div className="h-4 w-4 shrink-0 rounded-inline bg-muted" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3.5 w-1/3 rounded-inline bg-muted" />
              <div className="h-3 w-2/3 rounded-inline bg-muted" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function EmptyStreams() {
  return (
    <p className="py-3 text-sm text-muted-foreground">
      Nothing here yet. Apply this label to a scratchpad, channel, thread, or doc from its “Labels…” menu and it will
      show up here.
    </p>
  )
}

function MessagesSection({
  workspaceId,
  messages,
  isLoading,
  getActorName,
  currentUserId,
  resolveMessageStream,
}: {
  workspaceId: string
  messages: LabeledMessage[]
  isLoading: boolean
  getActorName: ReturnType<typeof useActors>["getActorName"]
  currentUserId: string | null
  resolveMessageStream: (streamId: string) => { name: string; type: StreamType }
}) {
  if (isLoading && messages.length === 0) return <MessagesLoading />
  if (messages.length === 0) return <EmptyMessages />
  return (
    <div className={RULED_ROWS}>
      {messages.map((message) => (
        <div key={message.id} className="py-3">
          <MessageItem
            workspaceId={workspaceId}
            streamId={message.streamId}
            message={message}
            authorName={getActorName(message.authorId, message.authorType)}
            currentUserId={currentUserId}
            streamLabel={resolveMessageStream(message.streamId)}
            surfaceClassName="py-0"
          />
        </div>
      ))}
    </div>
  )
}

function MessagesLoading() {
  return (
    <div className={RULED_ROWS}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex animate-pulse gap-3 py-3">
          <div className="h-8 w-8 shrink-0 rounded-full bg-muted" />
          <div className="flex-1 space-y-2 pt-0.5">
            <div className="h-3.5 w-1/3 rounded-inline bg-muted" />
            <div className="h-3 w-2/3 rounded-inline bg-muted" />
          </div>
        </div>
      ))}
    </div>
  )
}

function EmptyMessages() {
  return (
    <p className="py-3 text-sm text-muted-foreground">
      No messages yet. Pick “Label message” from any message's menu to file it under this label.
    </p>
  )
}

function NotFound({ workspaceId }: { workspaceId: string }) {
  return (
    <div className="py-3">
      <h3 className="text-sm font-semibold">Label not found</h3>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">
        This label may have been deleted or is no longer shared with you.
      </p>
      <Link to={`/w/${workspaceId}/labels`} className={cn(buttonVariants({ variant: "outline", size: "md" }), "mt-4")}>
        Back to labels
      </Link>
    </div>
  )
}
