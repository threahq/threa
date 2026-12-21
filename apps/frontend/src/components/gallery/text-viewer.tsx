import { useMemo, useRef, type RefObject } from "react"
import { LoaderCircle } from "@/components/icons"
import { Virtualizer, type CustomItemComponentProps } from "virtua"
import { indexRows, rowAt } from "./text-rows"
import { useTextContent } from "./use-text-content"

interface TextViewerProps {
  url: string
  filename: string
}

export function TextViewer({ url, filename }: TextViewerProps) {
  const { content, error } = useTextContent(url || null)

  if (!url || (content === null && !error)) {
    return (
      <div className="absolute inset-0 flex items-center justify-center">
        <LoaderCircle className="h-6 w-6 animate-spin text-white/50" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="absolute inset-0 flex items-center justify-center">
        <p className="text-sm text-white/70">Couldn't load {filename}.</p>
      </div>
    )
  }

  return <PlainTextPanel content={content ?? ""} />
}

const WINDOWED_FROM_CHARS = 512 * 1024

const BUFFER_SIZE_PX = 600

const TEXT_CLASSES =
  "px-4 py-6 sm:px-8 sm:py-8 font-mono text-xs leading-relaxed text-foreground [font-variant-ligatures:none]"

export function PlainTextPanel({ content }: { content: string }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  return (
    <div className="absolute inset-0 pb-16 pt-14 sm:py-16">
      <div
        ref={scrollRef}
        data-gallery-text-viewer="true"
        className="mx-auto h-full w-full max-w-[800px] overflow-auto overscroll-contain rounded-surface bg-card text-foreground sm:border sm:border-border sm:shadow-2xl"
      >
        {content.length < WINDOWED_FROM_CHARS ? (
          <pre className={`${TEXT_CLASSES} whitespace-pre`}>{content}</pre>
        ) : (
          <WindowedText content={content} scrollRef={scrollRef} />
        )}
      </div>
    </div>
  )
}

function TextRow({ style, children, ref }: CustomItemComponentProps) {
  return (
    <div ref={ref} style={{ ...style, contain: "none" }} className="min-h-[1lh] whitespace-pre">
      {children}
    </div>
  )
}

function WindowedText({ content, scrollRef }: { content: string; scrollRef: RefObject<HTMLDivElement | null> }) {
  const rows = useMemo(() => indexRows(content), [content])
  const keepMounted = useMemo(() => [rows.widest], [rows.widest])
  return (
    <div className={TEXT_CLASSES}>
      <Virtualizer
        scrollRef={scrollRef}
        data={rows.starts}
        item={TextRow}
        bufferSize={BUFFER_SIZE_PX}
        keepMounted={keepMounted}
      >
        {(start) => <>{rowAt(content, start)}</>}
      </Virtualizer>
      {rows.truncated && (
        <p className="pt-6 font-sans text-muted-foreground">The preview stops here, before the end of the file.</p>
      )}
    </div>
  )
}
