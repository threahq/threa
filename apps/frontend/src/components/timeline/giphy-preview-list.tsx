import { memo, useMemo } from "react"
import { extractGiphyRefs, type JSONContent } from "@threahq/prosemirror"
import { GiphyEmbedBlock } from "@/lib/markdown/giphy-embed-block"

/**
 * Renders a GIF preview card for each `giphy:` reference in a message body,
 * stacked below the message like attachment and memo previews. The inline
 * `giphy:` chips stay in the rendered markdown; this surfaces the actual GIFs.
 * Returns nothing when the body has no GIF references.
 */
export const GiphyPreviewList = memo(function GiphyPreviewList({ contentJson }: { contentJson: JSONContent }) {
  const refs = useMemo(() => extractGiphyRefs(contentJson), [contentJson])
  if (refs.length === 0) return null

  return (
    <div className="mt-2 flex flex-col items-start gap-2">
      {refs.map((ref) => (
        <GiphyEmbedBlock
          key={ref.giphyUrl}
          giphyUrl={ref.giphyUrl}
          title={ref.title}
          width={ref.width}
          height={ref.height}
        />
      ))}
    </div>
  )
})
