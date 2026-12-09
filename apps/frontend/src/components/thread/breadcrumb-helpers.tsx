import { Link } from "react-router-dom"
import { BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useStreamTitlePreview } from "@/components/layout/stream-title-preview"
import { EmojiText } from "@/components/workspace-emoji"
import { streamLabel } from "@/lib/streams"
import type { StreamType } from "@threahq/types"

interface StreamInfo {
  id: string
  type: StreamType
  displayName: string | null
  slug?: string | null
  rootStreamId?: string | null
}

interface AncestorBreadcrumbItemProps {
  stream: StreamInfo
  getNavigationUrl: (streamId: string) => string
  maxWidth?: number
}

export function AncestorBreadcrumbItem({ stream, getNavigationUrl, maxWidth = 120 }: AncestorBreadcrumbItemProps) {
  const displayName = streamLabel(stream, "breadcrumb")
  const { anchorProps, overlay } = useStreamTitlePreview(displayName)

  return (
    <div key={stream.id} className="contents">
      <BreadcrumbItem style={{ maxWidth }}>
        <Tooltip>
          <TooltipTrigger asChild>
            <BreadcrumbLink asChild>
              <Link to={getNavigationUrl(stream.id)} className="truncate block" {...anchorProps}>
                <EmojiText>{displayName}</EmojiText>
              </Link>
            </BreadcrumbLink>
          </TooltipTrigger>
          <TooltipContent>
            <EmojiText>{displayName}</EmojiText>
          </TooltipContent>
        </Tooltip>
      </BreadcrumbItem>
      <BreadcrumbSeparator />
      {overlay}
    </div>
  )
}

interface CurrentBreadcrumbItemProps {
  label: string
  maxWidth: number
}

export function CurrentBreadcrumbItem({ label, maxWidth }: CurrentBreadcrumbItemProps) {
  const { anchorProps, overlay } = useStreamTitlePreview(label)

  return (
    <BreadcrumbItem style={{ maxWidth }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <BreadcrumbPage className="truncate" {...anchorProps}>
            <EmojiText>{label}</EmojiText>
          </BreadcrumbPage>
        </TooltipTrigger>
        <TooltipContent>
          <EmojiText>{label}</EmojiText>
        </TooltipContent>
      </Tooltip>
      {overlay}
    </BreadcrumbItem>
  )
}
