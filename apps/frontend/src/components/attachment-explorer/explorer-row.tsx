import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { categoryFromMime } from "@threahq/types"
import { Hash, ExternalLink } from "lucide-react"
import { attachmentsApi, type AttachmentSearchItem } from "@/api/attachments"
import { useFormattedDate } from "@/hooks"
import { isRenderableImageAttachment } from "@/lib/attachment-kind"
import { formatFileSize } from "@/lib/file-size"
import { cn } from "@/lib/utils"
import { CATEGORY_META } from "./category"
import { attachmentSource } from "./source-link"

interface ExplorerRowProps {
  workspaceId: string
  item: AttachmentSearchItem
  isSelected: boolean
  onSelect: (id: string) => void
  onSelectAttachment?: (item: AttachmentSearchItem) => void
}

export function ExplorerRow({ workspaceId, item, isSelected, onSelect, onSelectAttachment }: ExplorerRowProps) {
  const { formatTime, formatRelative } = useFormattedDate()
  const category = categoryFromMime(item.mimeType)
  const meta = CATEGORY_META[category]
  const Icon = meta.icon
  const renderableImage = isRenderableImageAttachment(item)

  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!renderableImage) return
    let cancelled = false
    attachmentsApi
      .getDownloadUrl(workspaceId, item.id, { variant: "thumbnail" })
      .then((url) => {
        if (!cancelled) setThumbnailUrl(url)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [workspaceId, item.id, renderableImage])

  const createdAt = new Date(item.createdAt)
  const source = attachmentSource(workspaceId, item)
  const sourceLabel =
    source?.kind === "doc" ? `Open in ${item.streamName ?? "doc"}` : `Open in #${item.streamSlug ?? "stream"}`

  return (
    <button
      type="button"
      onClick={() => (onSelectAttachment ? onSelectAttachment(item) : onSelect(item.id))}
      className={cn(
        "group/row reveal-host flex w-full items-center gap-3 rounded-item px-3 py-2 text-left transition-colors",
        "hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        isSelected && "bg-muted"
      )}
      aria-pressed={isSelected}
    >
      <div
        className={cn(
          "flex h-8 w-8 flex-none items-center justify-center overflow-hidden rounded-md",
          !thumbnailUrl && "text-muted-foreground"
        )}
      >
        {thumbnailUrl ? (
          <img src={thumbnailUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <Icon className="h-4 w-4" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{item.filename}</div>
        <div className="flex items-center gap-1 truncate text-xs text-muted-foreground">
          {item.streamSlug ? (
            <>
              <Hash className="h-3 w-3 flex-none" />
              <span className="truncate">{item.streamSlug}</span>
              <span aria-hidden>·</span>
            </>
          ) : null}
          {item.uploaderName ? (
            <>
              <span className="truncate">{item.uploaderName}</span>
              <span aria-hidden>·</span>
            </>
          ) : null}
          <span className="flex-none" title={formatTime(createdAt)}>
            {formatRelative(createdAt, undefined, { terse: true })}
          </span>
          <span aria-hidden>·</span>
          <span className="flex-none">{formatFileSize(item.sizeBytes)}</span>
        </div>
      </div>
      {source && !onSelectAttachment ? (
        <Link
          to={source.to}
          onClick={(e) => {
            e.stopPropagation()
            source.onFollow?.(e)
          }}
          className="flex-none rounded p-1 text-muted-foreground reveal-actions hover:bg-background hover:text-foreground"
          aria-label={sourceLabel}
          title={sourceLabel}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      ) : null}
    </button>
  )
}
