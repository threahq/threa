import { LoaderCircle } from "@/components/icons"
import { PlainTextPanel } from "./text-viewer"
import { useTextContent } from "./use-text-content"
import { Surface } from "@/components/ui/surface"

interface HtmlViewerProps {
  url: string
  filename: string
  rawMode?: boolean
  variant?: "gallery" | "inline"
}

export function HtmlViewer({ url, filename, rawMode = false, variant = "gallery" }: HtmlViewerProps) {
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
    if (rawMode) {
      return (
        <div className="w-full">
          <Surface
            kind="raised"
            className="mx-auto w-full max-w-[800px] max-h-[60vh] overflow-auto overscroll-contain text-foreground"
          >
            <pre className="whitespace-pre-wrap px-4 py-4 font-mono text-xs leading-relaxed text-foreground">
              {content ?? ""}
            </pre>
          </Surface>
        </div>
      )
    }
    return (
      <div className="w-full">
        <iframe
          srcDoc={content ?? ""}
          title={filename}
          sandbox=""
          referrerPolicy="no-referrer"
          className="mx-auto block h-[60vh] w-full max-w-[800px] rounded-surface border border-border bg-white"
        />
      </div>
    )
  }

  if (rawMode) return <PlainTextPanel content={content ?? ""} />

  return (
    <div className="absolute inset-0 pb-16 pt-14 sm:py-16">
      <iframe
        data-gallery-text-viewer="true"
        srcDoc={content ?? ""}
        title={filename}
        sandbox=""
        referrerPolicy="no-referrer"
        className="mx-auto block h-full w-full max-w-[800px] rounded-surface bg-white sm:border sm:border-border sm:shadow-2xl"
      />
    </div>
  )
}
