import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react"
import { GifChip } from "@/components/giphy/gif-chip"
import type { GiphyEmbedAttrs } from "./giphy-embed-extension"

export function GiphyEmbedView({ node }: NodeViewProps) {
  const attrs = node.attrs as GiphyEmbedAttrs
  return (
    <NodeViewWrapper as="span" data-type="giphy-embed" className="inline">
      <GifChip label={attrs.title || "GIF"} />
    </NodeViewWrapper>
  )
}
