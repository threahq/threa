import { getRunCollapseMembers, setBlockCollapse } from "@/lib/markdown/collapse-cache"
import { composeBlockCollapseKey } from "@/lib/markdown/markdown-block-context"
import { isSameAuthorRun } from "@/lib/message-grouping"
import { isPastFrontier } from "@/lib/read-frontier"
import { isGroupableMessage, type TimelineItem } from "./event-list"

export type RunFold =
  | {
      state: "folded"
      key: string
      headMessageId: string
      lastMessageId: string
      hiddenCount: number
      unreadCount: number
    }
  | { state: "open"; key: string; headMessageId: string; lastMessageId: string; isLast: boolean }

export interface RunFoldStore {
  subscribe(listener: () => void): () => void
  getVersion(): number
  reportHeight(messageId: string, heightPx: number): void
  heightOf(messageId: string): number | undefined
  trackRuns(runs: Array<{ messageIds: string[]; tall: boolean }>, collapseAtHeight: number): void
  setCollapsed(fold: RunFold, collapsed: boolean): void
  toggledRun: { headMessageId: string; collapsed: boolean } | null
  revealedBy: Map<string, string>
  spentReveals: Set<string>
  foldedThrough: Map<string, string>
}

export function createRunFoldStore(): RunFoldStore {
  const heights = new Map<string, number>()
  const runOf = new Map<string, { messageIds: string[]; tall: boolean }>()
  let threshold = Infinity
  const listeners = new Set<() => void>()
  let version = 0
  const store: RunFoldStore = {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getVersion: () => version,
    reportHeight(messageId, heightPx) {
      if (heights.get(messageId) === heightPx) return
      heights.set(messageId, heightPx)
      const run = runOf.get(messageId)
      if (!run) return
      const tall = run.messageIds.reduce((sum, id) => sum + (heights.get(id) ?? 0), 0) > threshold
      if (tall === run.tall) return
      run.tall = tall
      version++
      for (const listener of listeners) listener()
    },
    heightOf: (messageId) => heights.get(messageId),
    trackRuns(runs, collapseAtHeight) {
      runOf.clear()
      for (const run of runs) for (const id of run.messageIds) runOf.set(id, run)
      threshold = collapseAtHeight
    },
    setCollapsed(fold, collapsed) {
      const revealedBy = store.revealedBy.get(fold.key)
      if (revealedBy !== undefined) store.spentReveals.add(`${fold.key}\n${revealedBy}`)
      store.revealedBy.delete(fold.key)
      if (collapsed) store.foldedThrough.set(fold.key, fold.lastMessageId)
      store.toggledRun = { headMessageId: fold.headMessageId, collapsed }
      setBlockCollapse(fold.key, fold.headMessageId, "run", collapsed, runOf.get(fold.headMessageId)?.messageIds)
    },
    toggledRun: null,
    revealedBy: new Map(),
    spentReveals: new Set(),
    foldedThrough: new Map(),
  }
  return store
}

export function composeRunFoldKey(headMessageId: string): string {
  return composeBlockCollapseKey(headMessageId, "run", "head")
}

export interface FoldAuthorRunsOptions {
  store: RunFoldStore
  collapseAtHeight: number
  frontierSequence: bigint | null | undefined
  viewerId: string | null | undefined
  persisted: (key: string) => boolean | undefined
  revealMessageIds: ReadonlyArray<string | null | undefined>
}

interface RunMember {
  index: number
  messageId: string
  sequence: bigint
  own: boolean
}

function savedPrefixEnd(run: readonly RunMember[], saved: readonly string[]): number {
  let length = 0
  while (length < run.length && run[length].messageId === saved[length]) length++
  return length - 1
}

function messageIdOf(item: TimelineItem): string | undefined {
  if (item.type !== "event" || !isGroupableMessage(item.event)) return undefined
  return (item.event.payload as { messageId?: string } | undefined)?.messageId
}

export function foldAuthorRuns(items: TimelineItem[], options: FoldAuthorRunsOptions): TimelineItem[] {
  const { store } = options
  const runs: RunMember[][] = []
  let current: RunMember[] | null = null
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const messageId = messageIdOf(item)
    if (item.type !== "event" || !messageId) {
      current = null
      continue
    }
    const member = {
      index,
      messageId,
      sequence: BigInt(item.event.sequence),
      own: !!options.viewerId && item.event.actorId === options.viewerId,
    }
    const previous = current?.[current.length - 1]
    const previousItem = previous ? items[previous.index] : undefined
    const saved = current ? getRunCollapseMembers(composeRunFoldKey(current[0].messageId)) : undefined
    const restoresSaved =
      !item.conversationBoundary &&
      current !== null &&
      saved !== undefined &&
      saved[0] === current[0].messageId &&
      previous &&
      saved[current.length - 1] === previous.messageId &&
      saved[current.length] === messageId
    const sameAuthor =
      previousItem?.type === "event" &&
      isSameAuthorRun(
        {
          authorId: previousItem.event.actorId,
          authorType: previousItem.event.actorType,
          createdAtMs: Date.parse(previousItem.event.createdAt),
        },
        {
          authorId: item.event.actorId,
          authorType: item.event.actorType,
          createdAtMs: Date.parse(item.event.createdAt),
        }
      )
    if ((item.groupContinuation === true || restoresSaved) && current && sameAuthor) {
      current.push(member)
    } else {
      current = [member]
      runs.push(current)
    }
  }

  const frontier = options.frontierSequence
  const isUnread = (member: RunMember) => !member.own && isPastFrontier(member.sequence, frontier)

  const reveal = new Set(options.revealMessageIds.filter((id): id is string => !!id))
  const annotations = new Map<number, RunFold>()
  const hidden = new Set<number>()
  const tracked: Array<{ messageIds: string[]; tall: boolean }> = []

  for (const run of runs) {
    if (run.length < 2) continue
    const head = run[0]
    const last = run[run.length - 1]
    const key = composeRunFoldKey(head.messageId)

    let knownHeight = 0
    for (const member of run) knownHeight += store.heightOf(member.messageId) ?? 0
    const tall = knownHeight > options.collapseAtHeight
    tracked.push({ messageIds: run.map((member) => member.messageId), tall })
    const persisted = options.persisted(key)
    if (persisted !== true && !tall) continue

    let collapsed = persisted === true
    let end = run.length - 1
    if (collapsed) {
      const saved = getRunCollapseMembers(key)
      const through = saved
        ? savedPrefixEnd(run, saved)
        : run.findIndex((member) => member.messageId === store.foldedThrough.get(key))
      if (saved && through < 1) continue
      if (through > 0) end = through
      else store.foldedThrough.set(key, last.messageId)
      if (!store.revealedBy.has(key)) {
        const target = run
          .slice(1, end + 1)
          .find((member) => reveal.has(member.messageId) && !store.spentReveals.has(`${key}\n${member.messageId}`))
        if (target) store.revealedBy.set(key, target.messageId)
      }
    }
    if (store.revealedBy.has(key)) collapsed = false

    if (collapsed) {
      const folded = run.slice(1, end + 1)
      annotations.set(head.index, {
        state: "folded",
        key,
        headMessageId: head.messageId,
        lastMessageId: run[end].messageId,
        hiddenCount: folded.length,
        unreadCount: folded.filter(isUnread).length,
      })
      for (const member of folded) hidden.add(member.index)
    } else {
      store.foldedThrough.delete(key)
      for (const member of run) {
        annotations.set(member.index, {
          state: "open",
          key,
          headMessageId: head.messageId,
          lastMessageId: last.messageId,
          isLast: member === last,
        })
      }
    }
  }

  store.trackRuns(tracked, options.collapseAtHeight)
  if (annotations.size === 0) return items
  const out: TimelineItem[] = []
  for (let index = 0; index < items.length; index++) {
    if (hidden.has(index)) continue
    const item = items[index]
    const runFold = annotations.get(index)
    out.push(runFold && item.type === "event" ? { ...item, runFold } : item)
  }
  return out
}
