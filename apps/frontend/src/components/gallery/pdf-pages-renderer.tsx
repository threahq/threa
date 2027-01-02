import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Document, Page, pdfjs } from "react-pdf"
import { FileText } from "@/components/icons"
import pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"
import { PdfDecoderFactory } from "@/lib/pdf-decoders"
import "react-pdf/dist/Page/AnnotationLayer.css"
import "react-pdf/dist/Page/TextLayer.css"

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker

const PDF_OPTIONS = { BinaryDataFactory: PdfDecoderFactory }

interface PdfPagesRendererProps {
  url: string
  filename: string
  variant: "gallery" | "inline"
}

export default function PdfPagesRenderer({ url, filename, variant }: PdfPagesRendererProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState<number | null>(null)
  const [pageCount, setPageCount] = useState<number | null>(null)
  const [errored, setErrored] = useState(false)

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => setContainerWidth(el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    setPageCount(null)
    setErrored(false)
  }, [url])

  const file = useMemo(() => ({ url }), [url])

  const isGallery = variant === "gallery"

  if (errored) {
    return (
      <div
        data-gallery-text-viewer="true"
        className={
          isGallery
            ? "flex flex-col items-center gap-2 text-white/70"
            : "flex flex-col items-center gap-2 text-muted-foreground"
        }
      >
        <FileText className="h-6 w-6" />
        <div className="text-xs">Couldn't render this PDF.</div>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className={isGallery ? "text-xs text-white underline" : "text-xs ink-link"}
        >
          Open original
        </a>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      data-gallery-text-viewer="true"
      className={
        isGallery
          ? "mx-auto flex h-full w-full max-w-[900px] flex-col items-center gap-2 overflow-y-auto px-2 py-4"
          : "mx-auto flex max-h-[60vh] w-full max-w-[800px] flex-col items-center gap-2 overflow-y-auto px-2 py-2"
      }
    >
      {containerWidth !== null ? (
        <Document
          file={file}
          options={PDF_OPTIONS}
          suspense={false}
          onLoadSuccess={({ numPages }) => setPageCount(numPages)}
          onLoadError={() => setErrored(true)}
          loading={
            <div className={isGallery ? "py-10 text-xs text-white/70" : "py-10 text-xs text-muted-foreground"}>
              Loading {filename}…
            </div>
          }
          error={null}
          className="flex flex-col items-center gap-2"
        >
          {pageCount !== null
            ? Array.from({ length: pageCount }, (_, i) => (
                <Page
                  key={`page-${i + 1}`}
                  pageNumber={i + 1}
                  width={containerWidth - 16}
                  renderTextLayer={false}
                  renderAnnotationLayer={false}
                  className="overflow-hidden rounded-surface bg-white shadow-md"
                />
              ))
            : null}
        </Document>
      ) : null}
    </div>
  )
}
