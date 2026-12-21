import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type RefObject,
} from "react"
import { Ban, Paperclip } from "@/components/icons"
import { useCurrentPane, usePanel } from "@/contexts"
import {
  STREAM_DRAG_TYPE,
  readDroppedUrl,
  readStreamDrag,
  setMissedDropGuard,
  writeStreamDrag,
} from "@/lib/stream-drag"
import { isServerStreamId } from "@/lib/stream-ids"
import { isPinnedPagePane } from "@/lib/page-panes"
import type { PaneDrop, PaneEdge } from "@/lib/panel-tabs"
import { droppedFilesWithHandles } from "@/lib/uploads/file-handles"
import { cn } from "@/lib/utils"

const PANE_DRAG_TYPE = "application/x-threa-pane+json"

const EDGE_BAND = 0.25

const carriesTab = (data: DataTransfer) => data.types.includes(PANE_DRAG_TYPE) || data.types.includes(STREAM_DRAG_TYPE)

export const carriesAttachment = (data: DataTransfer) => data.types.includes("Files") && !carriesTab(data)

const carriesPane = (data: DataTransfer) =>
  carriesTab(data) || (!carriesAttachment(data) && data.types.includes("text/uri-list"))

const dropEffectOf = (data: DataTransfer) => (carriesTab(data) ? "move" : "link")

function readPaneDrag(data: DataTransfer, workspaceId: string): string | null {
  try {
    const payload = JSON.parse(data.getData(PANE_DRAG_TYPE)) as { workspaceId?: string; panelId?: string }
    if (payload.workspaceId === workspaceId && payload.panelId) return payload.panelId
  } catch {}
  return readStreamDrag(data, workspaceId)
}

let dragged: string | null = null

export const draggedTab = () => dragged

export function startTabDrag(event: DragEvent<HTMLElement>, workspaceId: string, panelId: string, label: string) {
  dragged = panelId
  const data = event.dataTransfer
  data.clearData()
  if (isServerStreamId(panelId)) {
    writeStreamDrag(data, workspaceId, panelId, label)
  }
  data.setData(PANE_DRAG_TYPE, JSON.stringify({ workspaceId, panelId }))
  data.effectAllowed = "all"
  setMissedDropGuard(true)
}

export function endTabDrag() {
  dragged = null
  setMissedDropGuard(false)
}

export function usePaneDragHandle(workspaceId: string, label: string, enabled = true) {
  const { panelId, shownPanes } = usePanel()
  const drops = usePaneDrop()
  const currentPane = useCurrentPane()
  if (!panelId || isPinnedPagePane(panelId) || shownPanes < 2 || !drops || !enabled) return {}
  return {
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      if (
        event.target instanceof Element &&
        event.target.closest('a[href], [draggable="true"]') !== event.currentTarget
      )
        return
      startTabDrag(event, workspaceId, panelId, label)
    },
    onDragEnd: endTabDrag,
    "data-pane-drag-handle": "",
    "data-pane-idle": currentPane === panelId ? undefined : "",
  }
}

export function paneDropZoneAt(
  box: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
  edges: readonly PaneEdge[]
): PaneEdge | "centre" {
  const reach: Record<PaneEdge, number> = {
    left: (x - box.left) / box.width,
    right: (box.left + box.width - x) / box.width,
    top: (y - box.top) / box.height,
    bottom: (box.top + box.height - y) / box.height,
  }
  const nearest = edges.filter((edge) => reach[edge] < EDGE_BAND).sort((a, b) => reach[a] - reach[b])[0]
  return nearest ?? "centre"
}

const REFUSED = "refused"

interface AttachDrop {
  kind: "attach"
  ring: Box | null
  over: boolean
  pane: { width: number; height: number }
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

const RING_GAP = 6
const RING_INSET = 4

function attachDrop(pane: Element, composer: AttachTarget, target: EventTarget | null): AttachDrop {
  const box = pane.getBoundingClientRect()
  const size = { width: Math.round(box.width), height: Math.round(box.height) }
  const root = composer.root()
  const card = root?.querySelector("[data-composer-card]") ?? root
  if (!card) return { kind: "attach", ring: null, over: false, pane: size }
  const at = card.getBoundingClientRect()
  const left = Math.round(Math.max(at.left - box.left - RING_GAP, RING_INSET))
  const top = Math.round(Math.max(at.top - box.top - RING_GAP, RING_INSET))
  const right = Math.round(Math.min(at.right - box.left + RING_GAP, size.width - RING_INSET))
  const bottom = Math.round(Math.min(at.bottom - box.top + RING_GAP, size.height - RING_INSET))
  return {
    kind: "attach",
    ring: right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null,
    over: target instanceof Node && card.contains(target),
    pane: size,
  }
}

interface AttachTarget {
  id: string
  root: () => Element | null
  attach: (files: File[]) => void
}

interface PaneDropTarget {
  drop: PaneDrop | AttachDrop | typeof REFUSED
  via: "pane" | "strip"
  of: string
}

interface PaneDropState {
  target: PaneDropTarget | null
  hover: (target: PaneDropTarget | null) => void
  refuses: (data: DataTransfer) => boolean
  land: (data: DataTransfer, drop: PaneDrop) => void
  offerAttach: (target: AttachTarget) => () => void
  attachTargetIn: (pane: Element, over: EventTarget | null) => AttachTarget | null
}

export const PaneDropContext = createContext<PaneDropState | null>(null)

const sameTarget = (a: PaneDropTarget | null, b: PaneDropTarget | null) => JSON.stringify(a) === JSON.stringify(b)

export function usePaneDropState(
  workspaceId: string,
  onLand: (panelId: string, drop: PaneDrop) => void
): PaneDropState {
  const { dropTab, dropLink, linkPane } = usePanel()
  const [target, setTarget] = useState<PaneDropTarget | null>(null)
  const carried = useRef<{ from: Element; pane: string | null } | null>(null)
  useEffect(() => {
    const start = (event: globalThis.DragEvent) => {
      const from = event.target instanceof Element ? event.target : null
      const href = from?.closest<HTMLAnchorElement>("a[href]")?.href
      carried.current = from && { from, pane: href ? linkPane(href) : null }
    }
    const end = () => {
      carried.current = null
    }
    window.addEventListener("dragstart", start)
    window.addEventListener("dragend", end)
    return () => {
      window.removeEventListener("dragstart", start)
      window.removeEventListener("dragend", end)
    }
  }, [linkPane])
  const refuses = useCallback((data: DataTransfer) => {
    const drag = carried.current
    return !carriesTab(data) && drag !== null && drag.from.isConnected && drag.pane === null
  }, [])
  const hover = useCallback(
    (next: PaneDropTarget | null) => setTarget((current) => (sameTarget(current, next) ? current : next)),
    []
  )
  const land = useCallback(
    (data: DataTransfer, drop: PaneDrop) => {
      setTarget(null)
      const panelId = readPaneDrag(data, workspaceId)
      dragged = null
      const url = panelId ? null : readDroppedUrl(data)
      let landed: string | null = null
      if (panelId) landed = dropTab(panelId, drop)
      else if (url) landed = dropLink(url, drop)
      if (landed) onLand(landed, drop)
    },
    [workspaceId, dropTab, dropLink, onLand]
  )

  const attachTargets = useRef<AttachTarget[]>([])
  const offerAttach = useCallback((target: AttachTarget) => {
    attachTargets.current = [...attachTargets.current, target]
    return () => {
      attachTargets.current = attachTargets.current.filter((offered) => offered !== target)
    }
  }, [])
  const attachTargetIn = useCallback((pane: Element, over: EventTarget | null) => {
    const inPane = attachTargets.current.filter((target) => pane.contains(target.root()))
    const holding = (node: Node | null) => inPane.find((target) => node !== null && target.root()?.contains(node))
    return holding(over instanceof Node ? over : null) ?? holding(document.activeElement) ?? inPane.at(-1) ?? null
  }, [])

  useEffect(() => {
    if (target === null) return
    const clear = () => setTarget(null)
    window.addEventListener("dragend", clear)
    window.addEventListener("drop", clear)
    return () => {
      window.removeEventListener("dragend", clear)
      window.removeEventListener("drop", clear)
    }
  }, [target])

  return useMemo(
    () => ({ target, hover, refuses, land, offerAttach, attachTargetIn }),
    [target, hover, refuses, land, offerAttach, attachTargetIn]
  )
}

export function usePaneDrop(): PaneDropState | null {
  return useContext(PaneDropContext)
}

const overTextField = (event: DragEvent<HTMLElement>) =>
  event.target instanceof Element && event.target.closest('[contenteditable="true"], input, textarea') !== null

export function paneDropZone(drops: PaneDropState | null, of: string, edges: readonly PaneEdge[]) {
  if (!drops || isPinnedPagePane(of)) return undefined
  const { hover, refuses, land, attachTargetIn } = drops
  const dropAt = (event: DragEvent<HTMLElement>): PaneDrop | typeof REFUSED | null => {
    if (event.defaultPrevented || !carriesPane(event.dataTransfer) || overTextField(event)) return null
    if (refuses(event.dataTransfer)) return REFUSED
    if (!event.dataTransfer.types.includes(PANE_DRAG_TYPE)) dragged = null
    const zone = paneDropZoneAt(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY, edges)
    if (zone !== "centre") return { kind: "edge", of, side: zone }
    return { kind: "tab", of, before: null }
  }
  const paneUnder = (event: DragEvent<HTMLElement>) =>
    (event.target as Element).closest<HTMLElement>("[data-panel-tab]") ?? event.currentTarget
  return {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (carriesAttachment(event.dataTransfer)) {
        const pane = paneUnder(event)
        const composer = attachTargetIn(pane, event.target)
        if (event.defaultPrevented && !composer?.root()?.contains(event.target as Node)) {
          const refused = (event.target as Element).closest("[data-refuses-files]") !== null
          hover(refused ? { drop: REFUSED, via: "pane", of: pane.dataset.panelTab ?? of } : null)
          return
        }
        const drop = composer ? attachDrop(pane, composer, event.target) : REFUSED
        hover({ drop, via: "pane", of: pane.dataset.panelTab ?? of })
        if (event.defaultPrevented) return
        event.preventDefault()
        event.dataTransfer.dropEffect = composer ? "copy" : "none"
        return
      }
      if (event.defaultPrevented) {
        if ((event.target as Element).closest('[contenteditable="true"], [data-composer-card]')) hover(null)
        return
      }
      const drop = dropAt(event)
      hover(drop && { drop, via: "pane", of })
      if (!drop) return
      event.preventDefault()
      event.dataTransfer.dropEffect = drop === REFUSED ? "none" : dropEffectOf(event.dataTransfer)
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hover(null)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (carriesAttachment(event.dataTransfer)) {
        if (event.defaultPrevented) return
        event.preventDefault()
        hover(null)
        attachTargetIn(paneUnder(event), event.target)?.attach(droppedFilesWithHandles(event.dataTransfer))
        return
      }
      const drop = dropAt(event)
      if (!drop || drop === REFUSED) return
      event.preventDefault()
      land(event.dataTransfer, drop)
    },
  }
}

interface PaneAttachTargetProps {
  root: RefObject<Element | null>
  attach: ((files: File[]) => void) | null
}

export function PaneAttachTarget({ root, attach }: PaneAttachTargetProps) {
  const offerAttach = usePaneDrop()?.offerAttach
  const id = useId()
  const attachRef = useRef(attach)
  attachRef.current = attach
  const takes = attach !== null
  useEffect(() => {
    if (!offerAttach || !takes) return
    return offerAttach({ id, root: () => root.current, attach: (files) => attachRef.current?.(files) })
  }, [offerAttach, takes, id, root])
  return null
}

export function useStripDropZone(of: string | null) {
  const drops = usePaneDrop()
  if (!drops || of === null) return undefined
  const { hover, refuses, land } = drops
  const dropAt = (event: DragEvent<HTMLElement>): PaneDrop | null => {
    if (!carriesPane(event.dataTransfer) || refuses(event.dataTransfer)) return null
    const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-tab-id]")].map((tab) => ({
      id: tab.dataset.tabId!,
      box: tab.getBoundingClientRect(),
    }))
    const next = tabs.find(({ box }) => event.clientX < box.left + box.width / 2)
    return next ? { kind: "tab", of, before: next.id } : { kind: "tab", of: tabs.at(-1)?.id ?? of, before: null }
  }
  return {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      const drop = dropAt(event)
      if (!drop) return
      event.preventDefault()
      event.dataTransfer.dropEffect = dropEffectOf(event.dataTransfer)
      hover({ drop, via: "strip", of })
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hover(null)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const drop = dropAt(event)
      if (!drop) return
      event.preventDefault()
      land(event.dataTransfer, drop)
    },
  }
}

export function useStripCaret(of: string | null): { before: string | null } | null {
  const target = usePaneDrop()?.target
  if (target?.via !== "strip" || target.of !== of || target.drop === REFUSED || target.drop.kind !== "tab") return null
  return { before: target.drop.before }
}

const EDGE_SHAPES: Record<PaneEdge, string> = {
  left: "inset-y-0 left-0 border-l-2 border-primary",
  right: "inset-y-0 right-0 border-r-2 border-primary",
  top: "inset-x-0 top-0 h-1/2 border-t-2 border-primary",
  bottom: "inset-x-0 bottom-0 h-1/2 border-b-2 border-primary",
}

interface PaneDropIndicatorProps {
  of: string
  area: string
  width: number | null
}

export function PaneDropIndicator({ of, area, width }: PaneDropIndicatorProps) {
  const target = usePaneDrop()?.target
  if (target?.via !== "pane" || target.of !== of) return null
  return (
    <div aria-hidden className="pointer-events-none relative z-20 min-h-0 min-w-0" style={{ gridArea: area }}>
      <PaneDropShape drop={target.drop} width={width} />
    </div>
  )
}

const FRAMED_DROPS = {
  attach: { frame: "border-primary/70 bg-primary/5", badge: "bg-primary/15 text-primary", Icon: Paperclip },
  [REFUSED]: { frame: "border-muted-foreground/40 bg-muted/40", badge: "bg-muted text-muted-foreground", Icon: Ban },
}

const DIM = "bg-background/95 backdrop-blur-md"

const BADGE_ROOM = 112

function DropFrame({
  drop,
  className,
  style,
}: {
  drop: keyof typeof FRAMED_DROPS
  className?: string
  style?: CSSProperties
}) {
  const { frame, badge, Icon } = FRAMED_DROPS[drop]
  return (
    <div
      className={cn("flex items-center justify-center rounded-surface border-2 border-dashed", frame, className)}
      style={style}
    >
      <div className={cn("flex size-20 items-center justify-center rounded-full", badge)}>
        <Icon className="size-9" />
      </div>
    </div>
  )
}

function FramedDrop({ drop }: { drop: keyof typeof FRAMED_DROPS }) {
  return (
    <div data-testid="pane-drop-indicator" data-drop={drop} className={cn("absolute inset-0 p-3", DIM)}>
      <DropFrame drop={drop} className="h-full" />
    </div>
  )
}

const RING_RADIUS = 22

const FRAME_GAP = 12

function roundedRect({ left: x, top: y, width: w, height: h }: Box, r: number) {
  return (
    `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}` +
    `H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  )
}

function RingedDrop({ drop }: { drop: AttachDrop }) {
  const { ring, over, pane } = drop
  if (!ring) return <FramedDrop drop="attach" />
  const room = ring.top - 2 * FRAME_GAP
  return (
    <div
      data-testid="pane-drop-indicator"
      data-drop="attach"
      data-over={over || undefined}
      className="absolute inset-0"
    >
      <div
        className={cn("absolute inset-0", DIM)}
        style={{ clipPath: `path(evenodd, "M0 0H${pane.width}V${pane.height}H0Z${roundedRect(ring, RING_RADIUS)}")` }}
      />
      {room >= BADGE_ROOM && (
        <DropFrame
          drop="attach"
          className="absolute"
          style={{ left: FRAME_GAP, right: FRAME_GAP, top: FRAME_GAP, height: room }}
        />
      )}
      <div
        className={cn("absolute border-2 border-primary/70", over ? "border-solid" : "border-dashed")}
        style={{ ...ring, borderRadius: RING_RADIUS }}
      />
    </div>
  )
}

function PaneDropShape({ drop, width }: { drop: PaneDropTarget["drop"]; width: number | null }) {
  if (drop === REFUSED) return <FramedDrop drop={REFUSED} />
  if (drop.kind === "attach") return <RingedDrop drop={drop} />
  const beside = drop.kind === "edge" && (drop.side === "left" || drop.side === "right")
  return (
    <div
      data-testid="pane-drop-indicator"
      data-drop={drop.kind === "edge" ? drop.side : "centre"}
      className={cn(
        "absolute rounded-control bg-primary/10 ring-2 ring-primary/40 ring-inset",
        drop.kind === "edge" ? EDGE_SHAPES[drop.side] : "inset-0",
        beside && (width === null ? "w-1/2" : "max-w-full")
      )}
      style={beside && width !== null ? { width } : undefined}
    />
  )
}
