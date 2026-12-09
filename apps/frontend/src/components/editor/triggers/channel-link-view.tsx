import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react"
import { StreamChip } from "@/lib/markdown/stream-chip"
import type { ChannelNodeAttrs } from "./channel-extension"

export function ChannelLinkView({ node }: ReactNodeViewProps) {
  const { id, slug } = node.attrs as ChannelNodeAttrs
  return (
    <NodeViewWrapper as="span">
      <StreamChip id={id} slug={slug ?? ""} />
    </NodeViewWrapper>
  )
}
