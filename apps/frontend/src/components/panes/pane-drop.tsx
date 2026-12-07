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
import { Ban, Paperclip } from "lucide-react"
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

/**
 * Tabs and sidebar rows dropped on the stream page's panes: a pane's edge
 * splits beside it, its centre adds a tab, a tab strip splices between its
 * tabs. Native HTML5 drag, as the sidebar's rows already are (lib/stream-drag.ts), so a stream tab dropped
 * in the composer or another window is its permalink, and one dropped on a
 * sidebar section files it there. Desktop only, like the rows.
 */

/** A dragged tab: any pane id, where {@link STREAM_DRAG_TYPE} carries only streams. */
const PANE_DRAG_TYPE = "application/x-threa-pane+json"

/** How deep an edge's band reaches into a pane, as a share of its size. */
const EDGE_BAND = 0.25

const carriesTab = (data: DataTransfer) => data.types.includes(PANE_DRAG_TYPE) || data.types.includes(STREAM_DRAG_TYPE)

/**
 * Files to attach, even with the `file://` links Linux file managers add beside them. A tab or a sidebar row
 * stays a pane though it carries a file too: grabbed by its avatar, the browser adds the image.
 */
export const carriesAttachment = (data: DataTransfer) => data.types.includes("Files") && !carriesTab(data)

/**
 * A tab, a sidebar row, or any link, which opens the pane it brings up. Only the types are readable until the
 * drop, so a link dragged in from another window lights a zone whatever it names.
 */
const carriesPane = (data: DataTransfer) =>
  carriesTab(data) || (!carriesAttachment(data) && data.types.includes("text/uri-list"))

/** A dragged link allows only copy and link, so a move would refuse it. */
const dropEffectOf = (data: DataTransfer) => (carriesTab(data) ? "move" : "link")

function readPaneDrag(data: DataTransfer, workspaceId: string): string | null {
  try {
    const payload = JSON.parse(data.getData(PANE_DRAG_TYPE)) as { workspaceId?: string; panelId?: string }
    if (payload.workspaceId === workspaceId && payload.panelId) return payload.panelId
  } catch {
    // Not a tab: a sidebar row carries only the stream payload.
  }
  return readStreamDrag(data, workspaceId)
}

// The drag's payload is sealed until the drop, so the tab being dragged is kept beside it.
let dragged: string | null = null

/** The tab a drag of this page's own is carrying; null for a sidebar row or a link. */
export const draggedTab = () => dragged

/** Starts dragging the tab `panelId`, named `label`; a stream's tab carries its permalink too. */
export function startTabDrag(event: DragEvent<HTMLElement>, workspaceId: string, panelId: string, label: string) {
  dragged = panelId
  const data = event.dataTransfer
  // The link's own flavours name the page URL with this tab brought forward, which means nothing elsewhere.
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

/** Props that make a pane's header title drag its tab, while there is another pane to drop it on. */
export function usePaneDragHandle(workspaceId: string, label: string, enabled = true) {
  const { panelId, shownPanes } = usePanel()
  const drops = usePaneDrop()
  const currentPane = useCurrentPane()
  // A page pane is pinned to the route's first column, so it has nowhere to go.
  if (!panelId || isPinnedPagePane(panelId) || shownPanes < 2 || !drops || !enabled) return {}
  return {
    draggable: true,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      // A breadcrumb or other link inside the title drags as itself.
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

/** The edge band of `box` under the pointer, among `edges`, else the centre. */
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

/** A link this page knows brings up no pane, which no pane takes. */
const REFUSED = "refused"

/** Files dropped anywhere in a pane go to one of its composers, picked by {@link PaneDropState.attachTargetIn} on drop. */
interface AttachDrop {
  kind: "attach"
  /** The composer's box in the pane, ringed and left clear of the dim so a drop on its text shows where it lands. */
  ring: Box | null
  /** Whether the drag is over the composer itself. */
  over: boolean
  pane: { width: number; height: number }
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** How far the ring stands off the composer's card. */
const RING_GAP = 6
/** How far inside the pane's edge the ring stays: a doc fills its pane edge to edge. */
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
    // A card laid out outside the pane has nothing to ring.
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
  /** A strip draws its own caret; a pane's zone is drawn over the pane. */
  via: "pane" | "strip"
  /** The pane, or the strip's section, by the tab it shows. */
  of: string
}

interface PaneDropState {
  target: PaneDropTarget | null
  hover: (target: PaneDropTarget | null) => void
  /** Whether the drag is of a link begun on this page that brings up no pane. */
  refuses: (data: DataTransfer) => boolean
  land: (data: DataTransfer, drop: PaneDrop) => void
  /** Offers a composer to the files dropped on the pane holding it; returns its withdrawal. */
  offerAttach: (target: AttachTarget) => () => void
  /** The composer files dropped in `pane` go to: the one under the pointer, else the one being typed in, else the last mounted. */
  attachTargetIn: (pane: Element, over: EventTarget | null) => AttachTarget | null
}

/** Null where drops are off: a phone, a floating tab, a panel held by the aside. */
export const PaneDropContext = createContext<PaneDropState | null>(null)

const sameTarget = (a: PaneDropTarget | null, b: PaneDropTarget | null) => JSON.stringify(a) === JSON.stringify(b)

/** Where a drag over the stream page would land, for {@link PaneDropContext}; `onLand` hears of each pane dropped. */
export function usePaneDropState(
  workspaceId: string,
  onLand: (panelId: string, drop: PaneDrop) => void
): PaneDropState {
  const { dropTab, dropLink, linkPane } = usePanel()
  const [target, setTarget] = useState<PaneDropTarget | null>(null)
  // What a drag begun on this page carries: the pane its link brings up, null for a link that brings up none
  // and for anything else. A drag in from another window never starts here, so what it carries stays unread.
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
    // A source unmounted mid-drag never fires its dragend, and would answer for the next drag in from outside.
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
      // A drop that unmounts the tab's own handle leaves no node for its dragend to reach.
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

  // A drag cancelled, or dropped where no zone claimed it, never leaves the zone it last crossed.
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

/** A text field takes a dropped link as text, and the composer a dropped stream as a link, so a drag over one is its own. */
const overTextField = (event: DragEvent<HTMLElement>) =>
  event.target instanceof Element && event.target.closest('[contenteditable="true"], input, textarea') !== null

/**
 * Drop handlers for the pane showing `of`, whose `edges` split and whose
 * centre adds a tab. Undefined while drops are off.
 */
export function paneDropZone(drops: PaneDropState | null, of: string, edges: readonly PaneEdge[]) {
  // A route's page holds its column alone.
  if (!drops || isPinnedPagePane(of)) return undefined
  const { hover, refuses, land, attachTargetIn } = drops
  const dropAt = (event: DragEvent<HTMLElement>): PaneDrop | typeof REFUSED | null => {
    // A strip inside the pane has already claimed it.
    if (event.defaultPrevented || !carriesPane(event.dataTransfer) || overTextField(event)) return null
    if (refuses(event.dataTransfer)) return REFUSED
    // A tab whose handle lost its props mid-drag never fires its dragend; the next drag of anything else clears it.
    if (!event.dataTransfer.types.includes(PANE_DRAG_TYPE)) dragged = null
    const zone = paneDropZoneAt(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY, edges)
    if (zone !== "centre") return { kind: "edge", of, side: zone }
    return { kind: "tab", of, before: null }
  }
  // A composer portaled into its draft's pane bubbles through the pane it is mounted in, so files go by the DOM.
  const paneUnder = (event: DragEvent<HTMLElement>) =>
    (event.target as Element).closest<HTMLElement>("[data-panel-tab]") ?? event.currentTarget
  return {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (carriesAttachment(event.dataTransfer)) {
        const pane = paneUnder(event)
        const composer = attachTargetIn(pane, event.target)
        // A field that took the files itself is theirs to show, unless it is the composer's own text or it
        // took them only so they can't open in place of the app.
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
        // The editor or the composer's card claimed it, not a strip, so the zone the drag crossed on the way in clears.
        if ((event.target as Element).closest('[contenteditable="true"], [data-composer-card]')) hover(null)
        return
      }
      const drop = dropAt(event)
      hover(drop && { drop, via: "pane", of })
      if (!drop) return
      // Without preventDefault the browser refuses the drop outright.
      event.preventDefault()
      event.dataTransfer.dropEffect = drop === REFUSED ? "none" : dropEffectOf(event.dataTransfer)
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      // Crossing between children re-fires leave; only the pane's own boundary ends the hover.
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hover(null)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (carriesAttachment(event.dataTransfer)) {
        // The composer's text or card took them where they fell.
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
  /** Null while the composer takes no files. */
  attach: ((files: File[]) => void) | null
}

/**
 * Offers the composer under `root` to files dropped anywhere in its pane. Its own component, so a drag
 * crossing zones re-renders this and not the composer.
 */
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

/**
 * Drop handlers for the tab strip of the section showing `of`, splicing before
 * the shown tab whose middle the pointer is left of, else after the last shown
 * tab. Tabs carry `data-tab-id`.
 */
export function useStripDropZone(of: string | null) {
  const drops = usePaneDrop()
  if (!drops || of === null) return undefined
  const { hover, refuses, land } = drops
  const dropAt = (event: DragEvent<HTMLElement>): PaneDrop | null => {
    // A refused link is the pane's to refuse, over the whole of it.
    if (!carriesPane(event.dataTransfer) || refuses(event.dataTransfer)) return null
    const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-tab-id]")].map((tab) => ({
      id: tab.dataset.tabId!,
      box: tab.getBoundingClientRect(),
    }))
    const next = tabs.find(({ box }) => event.clientX < box.left + box.width / 2)
    // Appends after the last shown tab, where the caret is: anchored on `of`, the tab on show would drop onto itself.
    return next ? { kind: "tab", of, before: next.id } : { kind: "tab", of: tabs.at(-1)?.id ?? of, before: null }
  }
  // The pane under the strip reads `defaultPrevented` as the strip's claim, not as its own top edge.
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

/** Where a drop on the strip of the section showing `of` would splice, if one is over it. */
export function useStripCaret(of: string | null): { before: string | null } | null {
  const target = usePaneDrop()?.target
  if (target?.via !== "strip" || target.of !== of || target.drop === REFUSED || target.drop.kind !== "tab") return null
  return { before: target.drop.before }
}

// An edge drop marks its edge, so one previewing a width that fills the pane still reads as a split, not a tab.
const EDGE_SHAPES: Record<PaneEdge, string> = {
  left: "inset-y-0 left-0 border-l-2 border-primary",
  right: "inset-y-0 right-0 border-r-2 border-primary",
  top: "inset-x-0 top-0 h-1/2 border-t-2 border-primary",
  bottom: "inset-x-0 bottom-0 h-1/2 border-b-2 border-primary",
}

interface PaneDropIndicatorProps {
  of: string
  area: string
  /** What a pane dropped on a side edge opens at: its own width, where it brings one; else half of the pane's. */
  width: number | null
}

/** Where a drop over the pane showing `of` would land, drawn over the grid `area` it fills. */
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

/** The space a frame needs to hold its badge. */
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
      className={cn("flex items-center justify-center rounded-2xl border-2 border-dashed", frame, className)}
      style={style}
    >
      <div className={cn("flex size-20 items-center justify-center rounded-full", badge)}>
        <Icon className="size-9" />
      </div>
    </div>
  )
}

/** A drop that fills the whole pane: dimmed under a dashed frame, with its outcome in a badge. */
function FramedDrop({ drop }: { drop: keyof typeof FRAMED_DROPS }) {
  return (
    <div data-testid="pane-drop-indicator" data-drop={drop} className={cn("absolute inset-0 p-3", DIM)}>
      <DropFrame drop={drop} className="h-full" />
    </div>
  )
}

const RING_RADIUS = 22

/** The frame's gap from the pane's edges and from the ring below it, as the full frame's `p-3`. */
const FRAME_GAP = 12

function roundedRect({ left: x, top: y, width: w, height: h }: Box, r: number) {
  return (
    `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}` +
    `H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  )
}

/**
 * Files over a pane with a composer: the pane dims around the composer, which stays in view under a ring so a
 * drop on its text shows its caret. The frame holds the space above it, where there is room for the badge.
 */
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
        "absolute rounded-md bg-primary/10 ring-2 ring-primary/40 ring-inset",
        drop.kind === "edge" ? EDGE_SHAPES[drop.side] : "inset-0",
        beside && (width === null ? "w-1/2" : "max-w-full")
      )}
      style={beside && width !== null ? { width } : undefined}
    />
  )
}
