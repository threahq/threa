import { GiphyImage } from "@/components/giphy/giphy-image"
import { cn } from "@/lib/utils"

interface GiphyEmbedBlockProps {
  giphyUrl: string
  title: string
  width?: number
  height?: number
}

export function GiphyEmbedBlock({ giphyUrl, title, width, height }: GiphyEmbedBlockProps) {
  return (
    <div
      className={cn(
        "group inline-block rounded-surface border border-border bg-card p-1",
        "transition-[border-color,background-color,box-shadow] hover:border-primary/40 hover:bg-primary/[0.04] hover:shadow-sm"
      )}
      data-type="giphy-embed"
    >
      <GiphyImage url={giphyUrl} title={title} width={width} height={height} />
    </div>
  )
}
