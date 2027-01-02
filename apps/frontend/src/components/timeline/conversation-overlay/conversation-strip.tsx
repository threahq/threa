import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react"
import type { AuthorType } from "@threahq/types"
import { LoaderCircle } from "@/components/icons"
import { cn } from "@/lib/utils"
import { MetaLine } from "@/components/ui/meta-line"
import { useActors } from "@/hooks/use-actors"
import type { ViewportReading } from "@/hooks/use-timeline-scroll"
import { stripMarkdownToInline } from "@/lib/markdown"
import {
  formatDayDivider,
  formatMonthYear,
  formatShortMonth,
  formatShortMonthDay,
  formatTime,
  isSameDay,
} from "@/lib/dates"
import { conversationColor } from "./model"
import {
  STRIP_BAR_PITCH,
  STRIP_TICK_PITCH,
  bandBox,
  conversationsIn,
  itemShift,
  layoutStrip,
  localDayDate,
  segmentAt,
  segmentDay,
  stepByDay,
  strongestMark,
  type FeedStripRow,
  type StripItem,
  type StripLayout,
  type StripMark,
  type StripModel,
  type StripSegment,
} from "./strip-model"
import type { JumpResult, JumpState } from "./jump"

export interface StripItemDetail {
  actorId: string | null
  actorType: AuthorType | null
  markdown: string
  createdAt: string
}

export interface StripSource {
  readViewport: () => ViewportReading | null
  subscribeViewport: (onChange: () => void) => () => void
  scrollToItem: (index: number) => void
  scrollByScreen: (direction: -1 | 1) => void
  goToEnd: () => void
  describeItem: (index: number) => StripItemDetail | null
}

export interface TimelineStripSource extends StripSource {
  items: readonly StripItem[]
  goToDay: (day: string) => Promise<JumpResult>
  navigationMark: () => number | string
}

export interface FeedStripSource extends StripSource {
  rows: readonly FeedStripRow[]
}

export type StripDayJump = { day: string; state: JumpState }

export const STRIP_KEY_SETTLE_MS = 450
const TIP_CONVERSATION_LIMIT = 4
const ROW_SHARE_LIMIT = 6

type Probe = { segment: number; y: number; model: StripModel }
type Cursor = { segment: number; model: StripModel }
type StripFrame = { model: StripModel; layout: StripLayout }

export function useViewportFrames(source: StripSource | undefined, onFrame: (scrolled: boolean) => void): void {
  useLayoutEffect(() => {
    if (!source) return
    onFrame(false)
    let frame = 0
    const unsubscribe = source.subscribeViewport(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        onFrame(true)
      })
    })
    return () => {
      unsubscribe()
      cancelAnimationFrame(frame)
    }
  }, [source, onFrame])
}

function dayWords(day: string): string {
  return formatDayDivider(localDayDate(day))
}

function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function describeSegments(model: StripModel, from: number, to: number): string {
  const day = dayWords(segmentDay(model.segments[from]))
  const conversations = conversationsIn(model.segments, from, to + 1).length
  return conversations === 0 ? day : `${day}, ${countLabel(conversations, "conversation", "conversations")}`
}

function sliderValueAt(y: number, height: number): number {
  return height > 0 ? Math.round((1 - y / height) * 100) : 0
}

function stripLabel(segment: StripSegment, now: Date): string {
  if (segment.kind === "unread") return "New"
  if (segment.kind === "heading") return segment.label
  if (segment.kind === "month")
    return formatShortMonth(segment.month, segment.month.slice(0, 4) !== String(now.getFullYear()))
  const date = localDayDate(segmentDay(segment))
  return isSameDay(date, now) ? "Today" : formatShortMonthDay(date, date.getFullYear() !== now.getFullYear())
}

export function ConversationStrip({
  model: liveModel,
  source,
  workspaceId,
  colorIndexById,
  titleFor,
  onHighlight,
  focusedConversationId,
  dayJump,
  onGoToDay,
  onDismissJump,
}: {
  model: StripModel
  source: StripSource
  workspaceId: string
  colorIndexById: ReadonlyMap<string, number>
  titleFor: (conversationId: string) => string
  onHighlight: (conversationIds: readonly string[]) => void
  focusedConversationId: string | null
  dayJump: StripDayJump | null
  onGoToDay: (day: string) => void
  onDismissJump: () => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const bandRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    const measure = () => setHeight(track.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(track)
    return () => observer.disconnect()
  }, [])
  const live = useMemo<StripFrame>(
    () => ({ model: liveModel, layout: layoutStrip(liveModel, height) }),
    [liveModel, height]
  )
  const [held, setHeld] = useState<StripFrame | null>(null)
  const { model, layout } = held ?? live
  const shift = useMemo(() => (held ? itemShift(held.model, liveModel) : 0), [held, liveModel])
  const readRange = useCallback(() => {
    const range = source.readViewport()
    return range && { first: range.first - shift, last: range.last - shift }
  }, [source, shift])

  const [view, setView] = useState({ text: "", now: 0 })
  const placeBand = useCallback(() => {
    const band = bandRef.current
    if (!band) return
    const range = readRange()
    const box = range ? bandBox(model, layout, range) : null
    if (!range || !box) {
      band.style.visibility = "hidden"
      setView((current) => (current.text === "" ? current : { text: "", now: 0 }))
      return
    }
    band.style.visibility = "visible"
    band.style.transform = `translateY(${box.top}px)`
    band.style.height = `${box.height}px`
    const from = model.segmentOfItem[Math.max(0, Math.min(range.first, model.segmentOfItem.length - 1))]
    const to = model.segmentOfItem[Math.max(0, Math.min(range.last, model.segmentOfItem.length - 1))]
    const text = describeSegments(model, Math.min(from, to), Math.max(from, to))
    const now = sliderValueAt(box.top + box.height / 2, layout.height)
    setView((current) => (current.text === text && current.now === now ? current : { text, now }))
  }, [readRange, model, layout])

  useViewportFrames(source, placeBand)

  const [probeState, setProbe] = useState<Probe | null>(null)
  const [cursorState, setCursor] = useState<Cursor | null>(null)
  const probe = probeState?.model === model ? probeState : null
  const cursor = cursorState?.model === model ? cursorState.segment : null
  const dragRef = useRef<number | null>(null)
  const scrubRef = useRef({ frame: 0, pending: -1, last: -1 })
  const keyJumpRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelKeyJump = useCallback(() => {
    if (keyJumpRef.current !== null) clearTimeout(keyJumpRef.current)
    keyJumpRef.current = null
  }, [])
  useEffect(
    () => () => {
      cancelKeyJump()
      cancelAnimationFrame(scrubRef.current.frame)
    },
    [cancelKeyJump]
  )

  const highlightKey = probe
    ? conversationsIn(model.segments, probe.segment, probe.segment + 1)
        .map((share) => share.conversationId)
        .join("|")
    : ""
  useEffect(() => {
    onHighlight(highlightKey ? highlightKey.split("|") : [])
  }, [highlightKey, onHighlight])

  const probeAt = (clientY: number, frame: StripFrame = { model, layout }): Probe | null => {
    const track = trackRef.current
    if (!track || frame.model.segments.length === 0) return null
    const y = Math.max(0, Math.min(frame.layout.height, clientY - track.getBoundingClientRect().top))
    return { segment: segmentAt(frame.layout, y), y, model: frame.model }
  }

  const scrub = (index: number, now: boolean) => {
    const state = scrubRef.current
    state.pending = index
    if (now) {
      cancelAnimationFrame(state.frame)
      state.frame = 0
      state.last = index
      source.scrollToItem(index)
      return
    }
    if (state.frame) return
    state.frame = requestAnimationFrame(() => {
      state.frame = 0
      if (state.pending === state.last) return
      state.last = state.pending
      source.scrollToItem(state.pending)
    })
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current !== null || event.button !== 0) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const hit = probeAt(event.clientY)
    if (!hit) return
    if (dayJump?.state === "failed") onDismissJump()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = event.pointerId
    setHeld(live)
    cancelKeyJump()
    setCursor(null)
    setProbe(hit)
    const target = model.segments[hit.segment].target
    if (target.kind === "item") scrub(target.index + shift, true)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const dragging = dragRef.current === event.pointerId
    if (!dragging && event.pointerType === "touch") return
    const hit = probeAt(event.clientY)
    setProbe(hit)
    if (!dragging || !hit) return
    const target = model.segments[hit.segment].target
    if (target.kind === "item") scrub(target.index + shift, false)
  }

  const endDrag = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (dragRef.current !== event.pointerId) return
    dragRef.current = null
    setHeld(null)
    const hit = commit ? probeAt(event.clientY) : null
    const target = hit ? model.segments[hit.segment].target : null
    if (target?.kind !== "item") {
      cancelAnimationFrame(scrubRef.current.frame)
      scrubRef.current.frame = 0
    }
    if (target?.kind === "day") onGoToDay(target.day)
    setProbe(commit && event.pointerType === "mouse" ? probeAt(event.clientY, live) : null)
  }

  const goTo = (segment: number) => {
    const target = model.segments[segment].target
    cancelKeyJump()
    if (target.kind === "item") {
      setCursor(null)
      setProbe(null)
      source.scrollToItem(target.index + shift)
      return
    }
    setCursor({ segment, model })
    setProbe({ segment, y: layout.tops[segment] + layout.heights[segment] / 2, model })
    keyJumpRef.current = setTimeout(() => {
      keyJumpRef.current = null
      setCursor(null)
      setProbe(null)
      onGoToDay(target.day)
    }, STRIP_KEY_SETTLE_MS)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { segments, segmentOfItem, loadedFrom, loadedTo } = model
    if (segments.length === 0) return
    const range = readRange()
    const top = range ? segmentOfItem[range.first] : -1
    const bottom = range ? segmentOfItem[range.last] : -1
    const here = cursor ?? (top >= 0 ? top : segments.length - 1)
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown": {
        const direction = event.key === "ArrowUp" ? -1 : 1
        if (cursor !== null) {
          goTo(stepByDay(segments, cursor, direction))
          break
        }
        const atEdge = direction < 0 ? top >= 0 && top <= loadedFrom + 1 : bottom >= loadedTo - 1
        const beyond = direction < 0 ? loadedFrom > 0 : loadedTo < segments.length
        if (atEdge && beyond) {
          goTo(stepByDay(segments, direction < 0 ? loadedFrom : loadedTo - 1, direction))
          break
        }
        cancelKeyJump()
        source.scrollByScreen(direction)
        break
      }
      case "PageUp":
      case "PageDown":
        goTo(stepByDay(segments, here, event.key === "PageUp" ? -1 : 1))
        break
      case "Home": {
        const oldest = segments.findIndex((segment) => segment.kind === "day" || segment.kind === "bar")
        if (oldest >= 0) goTo(oldest)
        break
      }
      case "End":
        cancelKeyJump()
        setCursor(null)
        setProbe(null)
        source.goToEnd()
        break
      default:
        return
    }
    event.preventDefault()
  }

  const valueText = cursor !== null ? describeSegments(model, cursor, cursor) : view.text
  const failure = dayJump?.state === "failed" ? `Couldn't load ${dayWords(dayJump.day)}` : null
  const jumpSegment = dayJump
    ? model.segments.findIndex((segment) => segment.kind === "bar" && segment.day === dayJump.day)
    : -1

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Stream map"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={cursor !== null ? sliderValueAt(layout.tops[cursor], layout.height) : view.now}
      aria-valuetext={valueText || undefined}
      aria-busy={dayJump?.state === "pending"}
      data-testid="conversation-strip"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => endDrag(event, true)}
      onPointerCancel={(event) => endDrag(event, false)}
      onLostPointerCapture={(event) => endDrag(event, false)}
      onPointerLeave={() => {
        if (dragRef.current === null) setProbe(null)
      }}
      onKeyDown={onKeyDown}
      onBlur={() => {
        cancelKeyJump()
        setCursor(null)
        if (dragRef.current === null) setProbe(null)
      }}
      className={cn(
        "relative w-10 shrink-0 cursor-pointer touch-none select-none self-stretch border-r border-border/40 py-2 pl-1.5 pr-1 outline-hidden",
        "min-h-[min(20rem,45dvh)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [@media(pointer:coarse)]:w-12"
      )}
    >
      <div ref={trackRef} className="relative h-full">
        <StripRows
          model={model}
          layout={layout}
          colorIndexById={colorIndexById}
          focusedConversationId={focusedConversationId}
        />
        <div
          ref={bandRef}
          aria-hidden
          data-testid="conversation-strip-band"
          className="pointer-events-none absolute inset-x-[-3px] top-0 rounded-inline bg-foreground/[0.08] ring-1 ring-inset ring-foreground/20"
          style={{ visibility: "hidden" }}
        />
        {probe && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-[-3px] rounded-inline ring-1 ring-foreground/40"
            style={{ top: layout.tops[probe.segment] - 1, height: Math.max(3, layout.heights[probe.segment] + 2) }}
          />
        )}
        {dayJump?.state === "pending" && jumpSegment >= 0 && (
          <span
            aria-hidden
            data-testid="conversation-strip-pending"
            className="pointer-events-none absolute inset-x-[-3px] animate-pulse rounded-inline ring-2 ring-primary/60"
            style={{ top: layout.tops[jumpSegment] - 2, height: Math.max(5, layout.heights[jumpSegment] + 4) }}
          />
        )}
      </div>
      <span role="status" className="sr-only">
        {dayJump?.state === "pending" ? `Loading ${dayWords(dayJump.day)}` : ""}
      </span>
      <span role="alert" className="sr-only">
        {failure}
      </span>
      {failure && !probe && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-full z-30 ml-1 flex w-48 items-center gap-1.5 rounded-control border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
          style={{ top: jumpSegment >= 0 ? Math.max(0, layout.tops[jumpSegment] - 4) : 0 }}
        >
          {failure}
        </div>
      )}
      {dayJump?.state === "pending" && jumpSegment < 0 && (
        <LoaderCircle
          aria-hidden
          className="pointer-events-none absolute bottom-1 left-1/2 h-3 w-3 -translate-x-1/2 animate-spin text-muted-foreground"
        />
      )}
      {probe && (
        <StripTip
          model={model}
          segment={probe.segment}
          y={probe.y}
          stripHeight={layout.height}
          source={source}
          itemOffset={shift}
          workspaceId={workspaceId}
          colorIndexById={colorIndexById}
          titleFor={titleFor}
          failure={failure}
        />
      )}
    </div>
  )
}

const DIMMED = 0.18

function MarkDot({ mark }: { mark: StripMark }) {
  if (mark === null) return null
  return (
    <span
      aria-hidden
      data-mark={mark}
      className={cn(
        "absolute -left-[5px] top-1/2 h-1 w-1 -translate-y-1/2 rounded-full",
        mark === "mention" ? "bg-destructive" : "bg-primary"
      )}
    />
  )
}

const StripRows = memo(function StripRows({
  model,
  layout,
  colorIndexById,
  focusedConversationId,
}: {
  model: StripModel
  layout: StripLayout
  colorIndexById: ReadonlyMap<string, number>
  focusedConversationId: string | null
}) {
  const now = new Date()
  const dims = (conversationId: string | null) =>
    focusedConversationId !== null && conversationId !== focusedConversationId ? DIMMED : undefined
  return (
    <>
      {layout.rows.map((row) => {
        if (row.kind === "label") {
          const segment = model.segments[row.segment]
          return (
            <span
              key={`label:${row.segment}`}
              aria-hidden
              data-strip-label={segment.kind}
              className={cn(
                "absolute left-0 whitespace-nowrap font-mono text-[9px] leading-[14px]",
                segment.kind === "unread" ? "font-medium text-primary" : "text-muted-foreground",
                segment.kind === "heading" && "max-w-full overflow-hidden text-ellipsis"
              )}
              style={{ top: row.top }}
            >
              {stripLabel(segment, now)}
            </span>
          )
        }
        const pitch = row.kind === "ticks" ? STRIP_TICK_PITCH : STRIP_BAR_PITCH
        const thickness = Math.max(1, Math.min(row.height, pitch) - 1)
        const first = model.segments[row.from]
        const mark = row.kind === "ticks" ? strongestMark(model.segments, row.from, row.to) : null
        if (row.to - row.from === 1 && first.kind === "tick") {
          return (
            <span
              key={`row:${row.from}`}
              aria-hidden
              data-strip-tick={first.conversationId ?? ""}
              className="absolute left-0 rounded-full"
              style={{
                top: row.top,
                height: thickness,
                width: `${Math.round(first.weight * 100)}%`,
                opacity: dims(first.conversationId),
                backgroundColor:
                  first.conversationId === null
                    ? conversationColor(undefined, 0.5)
                    : conversationColor(colorIndexById.get(first.conversationId)),
              }}
            >
              <MarkDot mark={mark} />
            </span>
          )
        }
        const shares = conversationsIn(model.segments, row.from, row.to).sort((a, b) => b.count - a.count)
        const total = sumMessages(model.segments, row.from, row.to)
        const shown = shares.slice(0, ROW_SHARE_LIMIT)
        const rest = total - shown.reduce((sum, share) => sum + share.count, 0)
        return (
          <span
            key={`row:${row.from}`}
            aria-hidden
            className="absolute left-0"
            style={{ top: row.top, height: thickness, width: `${Math.min(100, 40 + total * 6)}%` }}
          >
            <span className="flex h-full gap-px overflow-hidden rounded-[2px]">
              {shown.map((share) => (
                <span
                  key={share.conversationId}
                  data-strip-share={share.conversationId}
                  className="min-w-[2px]"
                  style={{
                    flex: share.count,
                    opacity: dims(share.conversationId),
                    backgroundColor: conversationColor(
                      colorIndexById.get(share.conversationId),
                      row.kind === "bars" ? 0.8 : undefined
                    ),
                  }}
                />
              ))}
              {rest > 0 && (
                <span
                  className="min-w-[2px]"
                  style={{ flex: rest, opacity: dims(null), backgroundColor: conversationColor(undefined, 0.5) }}
                />
              )}
            </span>
            <MarkDot mark={mark} />
          </span>
        )
      })}
    </>
  )
})

function sumMessages(segments: readonly StripSegment[], from: number, to: number): number {
  let total = 0
  for (let i = from; i < to; i++) {
    const segment = segments[i]
    if (segment.kind === "bar") total += segment.total
    else if (segment.kind === "tick") total += 1
  }
  return total
}

function StripTip({
  model,
  segment,
  y,
  stripHeight,
  source,
  itemOffset,
  workspaceId,
  colorIndexById,
  titleFor,
  failure,
}: {
  model: StripModel
  segment: number
  y: number
  stripHeight: number
  source: StripSource
  itemOffset: number
  workspaceId: string
  colorIndexById: ReadonlyMap<string, number>
  titleFor: (conversationId: string) => string
  failure: string | null
}) {
  const { getActorName } = useActors(workspaceId)
  const tipRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tip = tipRef.current
    if (!tip) return
    const top = Math.max(0, Math.min(stripHeight + 16 - tip.offsetHeight, y - 10))
    tip.style.transform = `translateY(${top}px)`
  })
  const target = model.segments[segment]
  const dot = (conversationId: string | null) => (
    <span
      aria-hidden
      className="h-2 w-2 shrink-0 rounded-full"
      style={{
        backgroundColor:
          conversationId === null
            ? conversationColor(undefined, 0.5)
            : conversationColor(colorIndexById.get(conversationId)),
      }}
    />
  )

  let body: ReactNode
  if (target.kind === "tick") {
    const detail = source.describeItem(target.target.index + itemOffset)
    body = (
      <>
        <MetaLine
          className="text-[11px] text-muted-foreground"
          parts={[dayWords(target.day), detail && formatTime(new Date(detail.createdAt))]}
        />
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          {dot(target.conversationId)}
          <span className="truncate">
            {target.conversationId ? titleFor(target.conversationId) : "No conversation"}
          </span>
        </span>
        {detail && (
          <span className="truncate">
            <span className="font-medium">{getActorName(detail.actorId, detail.actorType)}</span>{" "}
            <span className="text-muted-foreground">{stripMarkdownToInline(detail.markdown)}</span>
          </span>
        )}
      </>
    )
  } else if (target.kind === "bar") {
    const shares = [...target.shares].sort((a, b) => b.count - a.count)
    const more = shares.length - TIP_CONVERSATION_LIMIT
    body = (
      <>
        <span className="font-medium">{dayWords(target.day)}</span>
        <span className="text-[11px] text-muted-foreground">{countLabel(target.total, "message", "messages")}</span>
        {shares.slice(0, TIP_CONVERSATION_LIMIT).map((share) => (
          <span key={share.conversationId} className="flex min-w-0 items-center gap-1.5">
            {dot(share.conversationId)}
            <span className="min-w-0 flex-1 truncate">{titleFor(share.conversationId)}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{share.count}</span>
          </span>
        ))}
        {more > 0 && <span className="text-[11px] text-muted-foreground">+{more} more</span>}
      </>
    )
  } else {
    let heading = target.kind === "heading" ? target.label : dayWords(segmentDay(target))
    if (target.kind === "month") heading = formatMonthYear(target.month)
    body = <span className="font-medium">{heading}</span>
  }

  return (
    <div
      ref={tipRef}
      aria-hidden
      data-testid="conversation-strip-tip"
      className="pointer-events-none absolute left-full top-0 z-30 ml-1 flex w-48 flex-col gap-0.5 rounded-control border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
    >
      {failure && <span className="border-b border-border/60 pb-1">{failure}</span>}
      {body}
    </div>
  )
}
