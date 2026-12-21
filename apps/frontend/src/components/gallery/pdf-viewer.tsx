import { lazy, Suspense } from "react"
import { FileText, LoaderCircle } from "@/components/icons"
import { useIsMobile } from "@/hooks/use-mobile"

const PdfPagesRenderer = lazy(() => import("./pdf-pages-renderer"))

interface PdfViewerProps {
  url: string
  filename: string
  variant?: "gallery" | "inline"
}

export function PdfViewer({ url, filename, variant = "gallery" }: PdfViewerProps) {
  const isInline = variant === "inline"
  const isMobile = useIsMobile()

  if (!url) {
    return isInline ? (
      <div className="flex h-32 w-full items-center justify-center">
        <FileText className="h-6 w-6 text-muted-foreground" />
      </div>
    ) : (
      <div className="absolute inset-0 flex items-center justify-center">
        <FileText className="h-8 w-8 text-white/50" />
      </div>
    )
  }

  if (isMobile) {
    const fallback = isInline ? (
      <div className="flex h-32 w-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <LoaderCircle className="h-4 w-4 animate-spin" />
        Loading PDF…
      </div>
    ) : (
      <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-white/70">
        <LoaderCircle className="h-4 w-4 animate-spin" />
        Loading PDF…
      </div>
    )
    const renderer = (
      <Suspense fallback={fallback}>
        <PdfPagesRenderer url={url} filename={filename} variant={variant} />
      </Suspense>
    )
    return isInline ? (
      <div className="w-full">{renderer}</div>
    ) : (
      <div className="absolute inset-0 pb-16 pt-14 sm:py-16">{renderer}</div>
    )
  }

  if (isInline) {
    return (
      <div className="w-full">
        <iframe
          src={url}
          title={filename}
          referrerPolicy="no-referrer"
          className="mx-auto block h-[60vh] w-full max-w-[800px] rounded-surface border border-border bg-white"
        />
      </div>
    )
  }

  return (
    <div className="absolute inset-0 pb-16 pt-14 sm:py-16">
      <iframe
        data-gallery-text-viewer="true"
        src={url}
        title={filename}
        referrerPolicy="no-referrer"
        className="mx-auto block h-full w-full max-w-[900px] rounded-surface bg-white sm:border sm:border-border sm:shadow-2xl"
      />
    </div>
  )
}
