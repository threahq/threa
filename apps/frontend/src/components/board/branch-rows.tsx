import { Fragment, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { CornerDownRight, GitBranch, ArrowRight, MoveRight, ChevronDown, ChevronUp, Scissors } from "lucide-react"
import { useStreamName } from "@/hooks/use-stream-name"
import { usePanel, createConversationPanelId } from "@/contexts"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import {
  BoardEventRowItem,
  LedgerBoardEventGroup,
  LedgerBoardEventRow,
  type BoardRow,
} from "@/components/board/board-row-item"
import { LedgerBranchRow } from "@/components/board/ledger-row"
import { DayDivider } from "@/components/timeline/day-divider"
import { UnreadDivider } from "@/components/timeline/unread-divider"
import { isContinuation } from "@/lib/message-grouping"
import { type RenderableMessage } from "@/components/message/message-item"
import type { BranchConversationView } from "@/lib/board/branch-grouping"

const INDENT_CLASS: Record<number, string> = {
  1: "ml-3 border-l-2 border-muted-foreground/20 pl-2 sm:pl-3",
  2: "ml-6 border-l-2 border-muted-foreground/20 pl-2 sm:pl-3",
}

export function ThreadSeamRow({
  workspaceId,
  streamId,
  direction,
  onSplit,
}: {
  workspaceId: string
  streamId: string
  direction: "down" | "up"
  onSplit?: () => void
}) {
  const label = useStreamName(workspaceId, streamId, "generic") ?? "thread"
  const Icon = direction === "up" ? MoveRight : CornerDownRight
  return (
    <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">continued in {label}</span>
      {direction === "down" && onSplit && <SplitThreadAction label={label} onConfirm={onSplit} />}
    </div>
  )
}

function SplitThreadAction({ label, onConfirm }: { label: string; onConfirm: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-muted-foreground/80 transition-colors hover:text-foreground"
        >
          <Scissors className="h-3 w-3 shrink-0" />
          Split into its own topic
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Split this thread into its own topic?</AlertDialogTitle>
          <AlertDialogDescription>
            {label} and its replies move out of this conversation into a new topic anchored to the thread. It stays on
            the card as a nested branch.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Split</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export interface BranchExpansion {
  workspaceId: string
  leadLineLength: number
  isExpanded: (branch: BranchConversationView) => boolean
  canCollapse: (branch: BranchConversationView) => boolean
  toggle: (branch: BranchConversationView) => void
}

interface BranchGroupProps {
  branch: BranchConversationView
  expansion?: BranchExpansion
  renderBranchMessage?: (branch: BranchConversationView, message: RenderableMessage, continuation: boolean) => ReactNode
  renderBranchTail?: (branch: BranchConversationView) => ReactNode
  renderAfterMessage?: (messageId: string) => ReactNode
}

export const BRANCH_SETTLING_RAIL_CLASS = "-left-2.5 sm:-left-3.5"
export const BRANCH_ACCENTED_SETTLING_RAIL_CLASS = "left-0"

function collectBranchSubtree(branch: BranchConversationView): {
  conversationIds: string[]
  messageIds: string[]
  settling: boolean
} {
  const conversationIds = [branch.conversationId]
  const messageIds = [...branch.memberMessageIds]
  let settling = branch.messages.some((m) => m.settling) || (branch.settlingMessageIds?.length ?? 0) > 0
  for (const child of branch.children) {
    const sub = collectBranchSubtree(child)
    conversationIds.push(...sub.conversationIds)
    messageIds.push(...sub.messageIds)
    settling = settling || sub.settling
  }
  return { conversationIds, messageIds, settling }
}

export function BranchGroup({
  branch,
  expansion,
  renderBranchMessage,
  renderBranchTail,
  renderAfterMessage,
}: BranchGroupProps) {
  const { getPanelUrl } = usePanel()
  const panelUrl = getPanelUrl(createConversationPanelId(branch.conversationId))
  if (expansion && !expansion.isExpanded(branch)) {
    const subtree = collectBranchSubtree(branch)
    return (
      <LedgerBranchRow
        workspaceId={expansion.workspaceId}
        title={branch.title}
        conversationIds={subtree.conversationIds}
        messageIds={subtree.messageIds}
        messageCount={branch.messages.length + branch.hiddenCount}
        lastMessage={branch.messages.at(-1) ?? null}
        leadLineLength={expansion.leadLineLength}
        settling={subtree.settling}
        onToggle={() => expansion.toggle(branch)}
      />
    )
  }
  const header = (
    <>
      <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate font-medium text-foreground/75">{branch.title}</span>
    </>
  )
  return (
    <div className="mt-3">
      <div className="flex items-center gap-1.5">
        {branch.pending ? (
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">{header}</div>
        ) : (
          <Link
            to={panelUrl}
            className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {header}
          </Link>
        )}
        {expansion?.canCollapse(branch) && (
          <button
            type="button"
            onClick={() => expansion.toggle(branch)}
            aria-expanded
            aria-label={`Collapse ${branch.title}`}
            className="ml-auto flex flex-1 justify-end rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronUp aria-hidden className="size-3.5 shrink-0" />
          </button>
        )}
      </div>
      <div className="mt-1 border-l-2 border-muted-foreground/25 pl-2 sm:pl-3 [&>*:first-child]:mt-0">
        {renderBranchMessage &&
          branch.messages.map((message, index) => {
            const prev = index > 0 ? branch.messages[index - 1] : null
            const continuation = prev != null && isContinuation(prev, message)
            return (
              <Fragment key={message.id}>
                {renderBranchMessage(branch, message, continuation)}
                {renderAfterMessage?.(message.id)}
              </Fragment>
            )
          })}
        {branch.hiddenCount > 0 && (
          <Link
            to={panelUrl}
            className="mt-3 flex w-fit items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            {branch.hiddenCount} more {branch.hiddenCount === 1 ? "reply" : "replies"}
          </Link>
        )}
        {branch.children.map((child) => (
          <BranchGroup
            key={child.conversationId}
            branch={child}
            expansion={expansion}
            renderBranchMessage={renderBranchMessage}
            renderBranchTail={renderBranchTail}
            renderAfterMessage={renderAfterMessage}
          />
        ))}
        {branch.overflow && (
          <Link
            to={panelUrl}
            className="mt-3 flex w-fit items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            Continue this thread
          </Link>
        )}
        {renderBranchTail?.(branch)}
      </div>
    </div>
  )
}

export function BranchProvenanceRow({ conversationId, title }: { conversationId: string; title: string }) {
  const { getPanelUrl } = usePanel()
  return (
    <Link
      to={getPanelUrl(createConversationPanelId(conversationId))}
      className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <GitBranch className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">Branched from {title}</span>
    </Link>
  )
}

export function ContinueThreadRow({ to, hiddenCount }: { to: string; hiddenCount: number }) {
  return (
    <Link
      to={to}
      aria-label={`Continue this thread (${hiddenCount} more)`}
      className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowRight className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">Continue this thread</span>
    </Link>
  )
}

export interface BranchedBoardRowProps {
  workspaceId: string
  renderMessage: (message: RenderableMessage, continuation: boolean) => ReactNode
  continueThreadTo: (streamId: string) => string
  onSplitThread?: (threadStreamId: string) => void
  renderBranchMessage?: (branch: BranchConversationView, message: RenderableMessage, continuation: boolean) => ReactNode
  renderBranchTail?: (branch: BranchConversationView) => ReactNode
  renderAfterMessage?: (messageId: string) => ReactNode
  branchExpansion?: BranchExpansion
  onRedirectSession?: () => void
  ledgerEventExpansion?: { isExpanded: (key: string) => boolean; toggle: (key: string) => void }
}

interface BranchedBoardRowsProps extends BranchedBoardRowProps {
  rows: BoardRow[]
}

function renderRowContent(row: BoardRow, props: BranchedBoardRowProps): ReactNode {
  const {
    workspaceId,
    renderMessage,
    continueThreadTo,
    renderBranchMessage,
    renderBranchTail,
    renderAfterMessage,
    branchExpansion,
    onSplitThread,
    onRedirectSession,
  } = props
  switch (row.kind) {
    case "message":
      return (
        <Fragment key={row.key}>
          {renderMessage(row.message, row.continuation)}
          {renderAfterMessage?.(row.message.id)}
        </Fragment>
      )
    case "event":
      return (
        <BoardEventRowItem
          key={row.key}
          row={row.row}
          workspaceId={workspaceId}
          onRedirectSession={onRedirectSession}
        />
      )
    case "ledger-event":
      return <LedgerBoardEventRow key={row.key} row={row.row} workspaceId={workspaceId} />
    case "ledger-event-group":
      return (
        <LedgerBoardEventGroup
          key={row.key}
          rows={row.rows}
          workspaceId={workspaceId}
          expanded={props.ledgerEventExpansion?.isExpanded(row.key) ?? false}
          onToggle={() => props.ledgerEventExpansion?.toggle(row.key)}
        />
      )
    case "seam":
      return (
        <ThreadSeamRow
          key={row.key}
          workspaceId={workspaceId}
          streamId={row.streamId}
          direction={row.direction}
          onSplit={onSplitThread ? () => onSplitThread(row.streamId) : undefined}
        />
      )
    case "branch-group":
      return (
        <BranchGroup
          key={row.key}
          branch={row.branch}
          expansion={branchExpansion}
          renderBranchMessage={renderBranchMessage}
          renderBranchTail={renderBranchTail}
          renderAfterMessage={renderAfterMessage}
        />
      )
    case "continue-thread":
      return <ContinueThreadRow key={row.key} to={continueThreadTo(row.streamId)} hiddenCount={row.hiddenCount} />
    case "day":
      return (
        <div key={row.key} className="-mx-timeline-gutter">
          <DayDivider dayStartMs={row.dayStartMs} />
        </div>
      )
    case "unread":
      return (
        <div key={row.key} className="relative isolate -mx-timeline-gutter h-6">
          <UnreadDivider isDimmed={row.isDimmed} />
        </div>
      )
    default: {
      const exhaustive: never = row
      return exhaustive
    }
  }
}

export function renderBranchedBoardRow(row: BoardRow, props: BranchedBoardRowProps): ReactNode {
  const content = renderRowContent(row, props)
  const depth = row.displayDepth ?? 0
  if (depth === 0) return content
  return (
    <div key={row.key} className={INDENT_CLASS[depth]}>
      {content}
    </div>
  )
}

export function BranchedBoardRows(props: BranchedBoardRowsProps) {
  return <>{props.rows.map((row) => renderBranchedBoardRow(row, props))}</>
}
