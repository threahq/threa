import { StreamTypes } from "@threahq/types"
import { EmojiText } from "@/components/workspace-emoji"
import { InAppLinkChip } from "@/components/in-app-link/in-app-link-chip"
import { streamChipParts } from "@/lib/streams"
import { useChannelChipById } from "./channel-link-context"

export function StreamChip({ id, slug }: { id: string; slug: string }) {
  const target = useChannelChipById()(id)
  const parts = streamChipParts(target?.type ?? StreamTypes.CHANNEL, target?.label ?? slug)
  return <InAppLinkChip icon={parts.icon} prefix={parts.prefix} label={<EmojiText>{parts.label}</EmojiText>} />
}
