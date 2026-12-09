import { useMemo } from "react"
import { MediaGallery } from "@/components/image-gallery"
import { useStreamEvents, useStreamFromStore } from "@/stores/stream-store"
import { useStreamContextRows } from "@/stores/stream-context-store"
import { deriveStreamContext } from "@/lib/stream-context/derive"
import { collapseContextRows } from "@/lib/stream-context/filter"
import { contextItemFromCached } from "@/lib/stream-context/from-cached"
import type { ContextItem } from "@/lib/stream-context/types"
import { useStreamContextGalleryItems } from "./use-stream-gallery-items"
import { useStreamContextScope } from "./use-stream-context-scope"

interface StreamContextGalleryProps {
  workspaceId: string
  streamId: string
  selectedKey: string | null
  onSelect: (key: string) => void
  onClose: () => void
}

export function StreamContextGallery({
  workspaceId,
  streamId,
  selectedKey,
  onSelect,
  onClose,
}: StreamContextGalleryProps) {
  const events = useStreamEvents(workspaceId, streamId)
  const stream = useStreamFromStore(workspaceId, streamId)
  const { rootStreamId, scope } = useStreamContextScope(workspaceId, streamId)
  const indexed = !stream?.e2eEnabled
  const rows = useStreamContextRows(workspaceId, streamId, rootStreamId, scope)
  const isGalleryOpen = selectedKey != null
  const contextItems = useMemo(() => {
    if (!isGalleryOpen) return []
    if (indexed)
      return collapseContextRows(rows ?? [])
        .map(contextItemFromCached)
        .filter((item): item is ContextItem => item !== null)
    return deriveStreamContext(events).items
  }, [events, isGalleryOpen, indexed, rows])
  const { items, initialIndex } = useStreamContextGalleryItems(workspaceId, contextItems, selectedKey)

  const isOpen = selectedKey != null && items.some((i) => i.attachmentId === selectedKey)

  return (
    <MediaGallery
      isOpen={isOpen}
      items={items}
      initialIndex={initialIndex}
      workspaceId={workspaceId}
      onClose={onClose}
      onItemChange={onSelect}
    />
  )
}
