import {
  Bell,
  File,
  FileEdit,
  Hash,
  MessageSquareDashed,
  MessageSquareText,
  User,
  UsersRound,
  type LucideIcon,
} from "lucide-react"
import { STREAM_TYPES, StreamTypes, type StreamType, type Visibility } from "@threahq/types"

export const GuestPublicIcon = UsersRound

export const VISIBILITY_LABELS: Record<Visibility, string> = {
  public: "Public",
  guest_public: "Open to guests",
  private: "Private",
}

export const STREAM_ICONS: Record<StreamType, LucideIcon> = {
  [StreamTypes.SCRATCHPAD]: FileEdit,
  [StreamTypes.CHANNEL]: Hash,
  [StreamTypes.DM]: User,
  [StreamTypes.THREAD]: MessageSquareText,
  [StreamTypes.SYSTEM]: Bell,
  [StreamTypes.ASIDE]: MessageSquareDashed,
  [StreamTypes.DOC]: File,
}

const FALLBACK_STREAM_ICON = MessageSquareText

function isStreamType(type: string | undefined): type is StreamType {
  return STREAM_TYPES.some((known) => known === type)
}

export function streamTypeIcon(type: string | undefined): LucideIcon {
  return isStreamType(type) ? STREAM_ICONS[type] : FALLBACK_STREAM_ICON
}

export interface StreamTypeVisual {
  Icon: LucideIcon
  tileClassName: string
}

function streamTileClassName(type: string | undefined): string {
  switch (type) {
    case StreamTypes.CHANNEL:
      return "bg-muted text-[hsl(200_60%_50%)]"
    case StreamTypes.SCRATCHPAD:
    case StreamTypes.DOC:
      return "bg-primary/10 text-primary"
    case StreamTypes.SYSTEM:
      return "bg-blue-500/10 text-blue-500"
    default:
      return "bg-muted text-muted-foreground"
  }
}

export function streamTypeVisual(type: string | undefined): StreamTypeVisual {
  return { Icon: streamTypeIcon(type), tileClassName: streamTileClassName(type) }
}
