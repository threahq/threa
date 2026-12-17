import { createContext, useContext, useEffect, useId, useMemo, useRef, type ReactNode } from "react"
import { createPortal } from "react-dom"
import {
  DndContext,
  DragOverlay,
  useDndContext,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
} from "@dnd-kit/core"
import { FileIcon, ImageIcon } from "lucide-react"
import type { Transaction } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import type { Editor } from "@tiptap/react"
import {
  ComposerPillDragPluginKey,
  composerPillDragNode,
  composerPillDropPoint,
  createComposerPillInsertTransaction,
  createComposerPillMoveTransaction,
  dropPositionAt,
  setComposerPillDragState,
  type ComposerPillDragSource,
} from "./composer-pill-drag-extension"
import { AttachmentPill } from "@/components/composer/attachment-pill"
import { formatFileSize } from "@/lib/file-size"
import {
  ComposerPillDragHost,
  type ComposerPillDragLifecycle,
  type ComposerPillGesture,
} from "./composer-pill-drag-host"
import { ComposerPillSensor } from "./composer-pill-sensor"
import { ComposerPillTouchGuide } from "./composer-pill-touch-guide"

const DRAGGABLE_ID = "composer-pill"
const DROPPABLE_ID = "composer-pill-editor"
const TOUCH_ACTIVATION_HAPTIC_MS = 10
const TOUCH_TARGET_HAPTIC_MS = 10
const TOUCH_DROP_HAPTIC_PATTERN_MS = [10, 20, 10]

const announcements: Announcements = {
  onDragStart: () => "Picked up the pill. Move to choose where it lands.",
  onDragOver: () => undefined,
  onDragEnd: () => "Dropped the pill.",
  onDragCancel: () => "Cancelled. The pill stayed where it was.",
}

function vibrate(win: Window, pattern: number | number[]) {
  try {
    win.navigator.vibrate?.(pattern)
  } catch {}
}

function resolveDropPos(host: ComposerPillDragHost, x: number, y: number): number | null {
  const view = host.getView()
  if (!view) return null
  const drag = ComposerPillDragPluginKey.getState(view.state)
  if (!drag) return null
  const sourceNode = composerPillDragNode(view.state, drag.source)
  if (!sourceNode) return null
  return dropPositionAt(view, x, y, sourceNode)
}

const ComposerPillDragHostContext = createContext<ComposerPillDragHost | null>(null)

export function useComposerPillDragHost(): ComposerPillDragHost | null {
  return useContext(ComposerPillDragHostContext)
}

export function createComposerPillCollisionDetection(host: ComposerPillDragHost): CollisionDetection {
  return ({ pointerCoordinates }) => {
    if (!host.engaged || !pointerCoordinates) return []
    const dropPos = resolveDropPos(host, pointerCoordinates.x, pointerCoordinates.y)
    if (dropPos === null) return []
    return [{ id: DROPPABLE_ID, data: { dropPos } }]
  }
}

function ComposerPillDragBridge({
  editor,
  host,
  ownerId,
}: {
  editor: Editor | null
  host: ComposerPillDragHost
  ownerId: string
}) {
  const { setNodeRef: setDraggableNode, listeners } = useDraggable({ id: DRAGGABLE_ID, data: host.dragData })
  const { setNodeRef: setDroppableNode } = useDroppable({ id: DROPPABLE_ID })
  const guideRef = useRef<ComposerPillTouchGuide | null>(null)

  useEffect(() => {
    host.setListeners(listeners)
  }, [host, listeners])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (!host.claimEditorSlot(ownerId)) return
    const view = editor.view
    const dom = view.dom
    setDraggableNode(dom)
    setDroppableNode(dom)
    host.attach(view)
    return () => {
      host.detach(view)
      setDraggableNode(null)
      setDroppableNode(null)
    }
  }, [editor, host, ownerId, setDraggableNode, setDroppableNode])

  useEffect(() => () => host.releaseEditorSlot(ownerId), [host, ownerId])

  useEffect(() => {
    const releaseGuide = () => {
      guideRef.current?.destroy()
      guideRef.current = null
    }
    const windowFor = (view: EditorView) => view.dom.ownerDocument.defaultView ?? window

    const applyDropAt = (gesture: ComposerPillGesture, x: number, y: number) => {
      const view = host.getView()
      const current = view ? ComposerPillDragPluginKey.getState(view.state) : null
      if (!view || !current) return
      const dropPos = resolveDropPos(host, x, y)
      if (gesture.kind === "touch") {
        guideRef.current?.update(view.state.doc, dropPos, x, y)
        if (dropPos !== null && dropPos !== current.dropPos) vibrate(windowFor(view), TOUCH_TARGET_HAPTIC_MS)
      }
      setComposerPillDragState(view, { source: current.source, dropPos })
    }

    const lifecycle: ComposerPillDragLifecycle = {
      start: (gesture) => {
        const view = host.getView()
        if (!view) return
        const node = composerPillDragNode(view.state, gesture.source)
        if (!node) return
        const dropPos =
          gesture.source.kind === "doc" ? composerPillDropPoint(view.state.doc, gesture.source.pos, node) : null
        setComposerPillDragState(view, { source: gesture.source, dropPos })
        if (gesture.kind !== "touch") return
        guideRef.current = new ComposerPillTouchGuide(view.dom.ownerDocument, windowFor(view))
        guideRef.current.update(view.state.doc, dropPos, gesture.startX, gesture.startY)
        vibrate(windowFor(view), TOUCH_ACTIVATION_HAPTIC_MS)
      },
      move: applyDropAt,
      end: (gesture, x, y) => {
        applyDropAt(gesture, x, y)
        const view = host.getView()
        releaseGuide()
        if (!view) return
        const drag = ComposerPillDragPluginKey.getState(view.state)
        let tr: Transaction | null = null
        if (drag && drag.dropPos !== null) {
          const node = composerPillDragNode(view.state, drag.source)
          tr =
            drag.source.kind === "doc"
              ? createComposerPillMoveTransaction(view.state, drag.source.pos, drag.dropPos)
              : node && createComposerPillInsertTransaction(view.state, node, drag.dropPos)
        }
        if (!tr) {
          setComposerPillDragState(view, null)
          return
        }
        view.dispatch(tr.setMeta(ComposerPillDragPluginKey, null).setMeta("uiEvent", "drop"))
        if (gesture.kind === "touch") vibrate(windowFor(view), TOUCH_DROP_HAPTIC_PATTERN_MS)
      },
      cancel: () => {
        const view = host.getView()
        releaseGuide()
        if (view) setComposerPillDragState(view, null)
      },
    }

    host.lifecycle = lifecycle
    return () => {
      releaseGuide()
      if (host.lifecycle === lifecycle) host.lifecycle = null
    }
  }, [host])

  useEffect(() => {
    if (!editor) return
    const onUpdate = () => {
      const drag = ComposerPillDragPluginKey.getState(editor.view.state)
      if (!drag) {
        if (host.dragActive) host.cancelActiveGesture?.()
        return
      }
      guideRef.current?.refresh(editor.view.state.doc, drag.dropPos)
    }
    editor.on("update", onUpdate)
    return () => {
      editor.off("update", onUpdate)
    }
  }, [editor, host])

  return null
}

function ComposerPillDragPreview({ host }: { host: ComposerPillDragHost }) {
  const { active } = useDndContext()
  const source = (active?.data.current as { source?: ComposerPillDragSource | null } | undefined)?.source ?? null
  const tray = source?.kind === "tray" ? source : null
  const offset = useMemo(() => {
    const rect = tray ? host.getView()?.dom.getBoundingClientRect() : null
    if (!rect) return null
    return { x: host.gestureStartX - rect.left, y: host.gestureStartY - rect.top }
  }, [host, tray])
  if (!tray || !offset) return null

  const { attrs } = tray
  return (
    <span
      data-testid="composer-pill-drag-preview"
      className="inline-flex"
      style={{ transform: `translate3d(${offset.x}px, calc(${offset.y}px - 50%), 0)` }}
    >
      <AttachmentPill
        icon={attrs.mimeType.startsWith("image/") ? ImageIcon : FileIcon}
        label={attrs.filename}
        secondary={attrs.sizeBytes == null ? undefined : formatFileSize(attrs.sizeBytes)}
        labelMaxWidth="max-w-[120px]"
        className="shadow-lg"
      />
    </span>
  )
}

function ComposerPillDndOwner({ editor, children }: { editor?: Editor | null; children?: ReactNode }) {
  const hostRef = useRef<ComposerPillDragHost | null>(null)
  hostRef.current ??= new ComposerPillDragHost()
  const host = hostRef.current
  const ownerId = useId()

  const sensors = useSensors(
    useSensor(
      ComposerPillSensor,
      useMemo(() => ({ host }), [host])
    )
  )
  const collisionDetection = useMemo(() => createComposerPillCollisionDetection(host), [host])

  return (
    <DndContext autoScroll sensors={sensors} collisionDetection={collisionDetection} accessibility={{ announcements }}>
      <ComposerPillDragHostContext.Provider value={host}>
        {editor !== undefined && <ComposerPillDragBridge editor={editor} host={host} ownerId={ownerId} />}
        {children}
        {createPortal(
          <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
            <ComposerPillDragPreview host={host} />
          </DragOverlay>,
          document.body
        )}
      </ComposerPillDragHostContext.Provider>
    </DndContext>
  )
}

export function ComposerPillDndHost({ children }: { children?: ReactNode }) {
  return <ComposerPillDndOwner>{children}</ComposerPillDndOwner>
}

export function ComposerPillDndProvider({ editor, children }: { editor: Editor | null; children?: ReactNode }) {
  const ancestorHost = useComposerPillDragHost()
  const ownerId = useId()
  const boundHostRef = useRef<ComposerPillDragHost | null | undefined>(undefined)
  if (boundHostRef.current === undefined) {
    boundHostRef.current = ancestorHost?.claimEditorSlot(ownerId) ? ancestorHost : null
  }
  const boundHost = boundHostRef.current
  if (boundHost) {
    return (
      <>
        <ComposerPillDragBridge editor={editor} host={boundHost} ownerId={ownerId} />
        {children}
      </>
    )
  }
  return <ComposerPillDndOwner editor={editor}>{children}</ComposerPillDndOwner>
}
