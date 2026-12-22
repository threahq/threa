import { GiphyImage } from "@/components/giphy/giphy-image"
import { cn } from "@/lib/utils"
import { surfaceVariants } from "@/components/ui/surface"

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
        surfaceVariants({ kind: "media" }),
        "group inline-block p-1",
        "transition-[background-color,box-shadow] hover:bg-muted hover:shadow-sm"
      )}
      data-type="giphy-embed"
    >
      <GiphyImage url={giphyUrl} title={title} width={width} height={height} />
    </div>
  )
}
