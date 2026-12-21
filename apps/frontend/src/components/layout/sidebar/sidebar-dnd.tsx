import { useState, type DragEvent, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import { STREAM_DRAG_TYPE, readStreamDrag, setMissedDropGuard, writeStreamDrag } from "@/lib/stream-drag"

export function DraggableStreamRow({
  workspaceId,
  streamId,
  label,
  children,
}: {
  workspaceId: string
  streamId: string
  label: string
  children: ReactNode
}) {
  const [isDragging, setIsDragging] = useState(false)

  const handleDragStart = (event: DragEvent<HTMLDivElement>) => {
    writeStreamDrag(event.dataTransfer, workspaceId, streamId, label)
    event.dataTransfer.effectAllowed = "all"
    setMissedDropGuard(true)
    setTimeout(() => setIsDragging(true), 0)
  }

  const handleDragEnd = () => {
    setMissedDropGuard(false)
    setIsDragging(false)
  }

  return (
    <div draggable onDragStart={handleDragStart} onDragEnd={handleDragEnd} className={cn(isDragging && "opacity-40")}>
      {children}
    </div>
  )
}

function useStreamDropZone(enabled: boolean, workspaceId: string, onDropStream: (streamId: string) => void) {
  const [isOver, setIsOver] = useState(false)
  const accepts = (event: DragEvent<HTMLDivElement>) => enabled && event.dataTransfer.types.includes(STREAM_DRAG_TYPE)

  return {
    isOver,
    dropProps: {
      onDragOver: (event: DragEvent<HTMLDivElement>) => {
        if (!accepts(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "move"
        setIsOver(true)
      },
      onDragLeave: (event: DragEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        setIsOver(false)
      },
      onDrop: (event: DragEvent<HTMLDivElement>) => {
        if (!accepts(event)) return
        event.preventDefault()
        setIsOver(false)
        const streamId = readStreamDrag(event.dataTransfer, workspaceId)
        if (streamId) onDropStream(streamId)
      },
    },
  }
}

export function StreamDropZone({
  enabled,
  workspaceId,
  onDropStream,
  children,
}: {
  enabled: boolean
  workspaceId: string
  onDropStream: (streamId: string) => void
  children: ReactNode
}) {
  const { isOver, dropProps } = useStreamDropZone(enabled, workspaceId, onDropStream)
  return (
    <div
      {...dropProps}
      className={cn("rounded-control transition-colors", isOver && "bg-primary/5 ring-2 ring-primary/40 ring-inset")}
    >
      {children}
    </div>
  )
}
