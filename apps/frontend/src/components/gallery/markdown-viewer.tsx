import { LoaderCircle } from "@/components/icons"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { PlainTextPanel } from "./text-viewer"
import { useTextContent } from "./use-text-content"
import { Surface } from "@/components/ui/surface"

interface MarkdownViewerProps {
  url: string
  filename: string
  rawMode?: boolean
  variant?: "gallery" | "inline"
}

export function MarkdownViewer({ url, filename, rawMode = false, variant = "gallery" }: MarkdownViewerProps) {
  const { content, error } = useTextContent(url || null)
  const isInline = variant === "inline"

  if (!url || (content === null && !error)) {
    return isInline ? (
      <div className="flex h-32 w-full items-center justify-center">
        <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    ) : (
      <div className="absolute inset-0 flex items-center justify-center">
        <LoaderCircle className="h-6 w-6 animate-spin text-white/50" />
      </div>
    )
  }

  if (error) {
    return isInline ? (
      <p className="px-4 py-4 text-xs text-muted-foreground">Couldn't load {filename}.</p>
    ) : (
      <div className="absolute inset-0 flex items-center justify-center">
        <p className="text-sm text-white/70">Couldn't load {filename}.</p>
      </div>
    )
  }

  if (isInline) {
    return (
      <div className="w-full">
        <Surface
          kind="raised"
          className="mx-auto w-full max-w-[800px] max-h-[60vh] overflow-auto overscroll-contain text-foreground"
        >
          {rawMode ? (
            <pre className="whitespace-pre-wrap px-4 py-4 font-mono text-xs leading-relaxed text-foreground">
              {content ?? ""}
            </pre>
          ) : (
            <div className="px-4 py-4">
              <MarkdownContent content={content ?? ""} />
            </div>
          )}
        </Surface>
      </div>
    )
  }

  if (rawMode) return <PlainTextPanel content={content ?? ""} />

  return (
    <div className="absolute inset-0 pb-16 pt-14 sm:py-16">
      <div
        data-gallery-text-viewer="true"
        className="mx-auto h-full w-full max-w-[800px] overflow-auto overscroll-contain rounded-surface bg-card text-foreground sm:border sm:border-border sm:shadow-2xl"
      >
        <div className="px-4 py-6 sm:px-8 sm:py-8">
          <MarkdownContent content={content ?? ""} />
        </div>
      </div>
    </div>
  )
}
