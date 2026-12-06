import { useMemo, useRef, type RefObject } from "react"
import { Loader2 } from "lucide-react"
import { Virtualizer, type CustomItemComponentProps } from "virtua"
import { indexRows, rowAt } from "./text-rows"
import { useTextContent } from "./use-text-content"

interface TextViewerProps {
  url: string
  filename: string
}

/**
 * Plain-text preview for the gallery — text/code/data files rendered verbatim in
 * monospace, no syntax highlighting and no wrapping (long lines scroll
 * horizontally) so code keeps its column layout. Matches the snippet editor's
 * deliberately plain posture.
 */
export function TextViewer({ url, filename }: TextViewerProps) {
  const { content, error } = useTextContent(url || null)

  if (!url || (content === null && !error)) {
    return (
      <div className="absolute inset-0 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-white/50" />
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

/**
 * A whole file in one `<pre>` keeps find-in-page and select-all working, but the browser lays out every line before
 * it paints the first: 0.3 s for a 900 KiB CSV on a desktop. Longer text mounts only the rows near the screen.
 */
const WINDOWED_FROM_CHARS = 512 * 1024

// Off-screen px kept mounted so a fling doesn't outrun mounting and flash blank lines.
const BUFFER_SIZE_PX = 600

// Ligatures off: Commit Mono's contextual alternates made shaping 13 times slower (6.3 s against 0.5 s for a 5 MiB
// file) and move glyphs by less than a pixel.
const TEXT_CLASSES =
  "px-4 py-6 sm:px-8 sm:py-8 font-mono text-xs leading-relaxed text-foreground [font-variant-ligatures:none]"

/**
 * The gallery's verbatim text surface, shared by the text viewer and the raw
 * modes of the markdown and html viewers. `data-gallery-text-viewer` opts the
 * panel out of the carousel's touch gestures so native scroll handles both axes.
 */
export function PlainTextPanel({ content }: { content: string }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  return (
    <div className="absolute inset-0 pb-16 pt-14 sm:py-16">
      <div
        ref={scrollRef}
        data-gallery-text-viewer="true"
        className="mx-auto h-full w-full max-w-[800px] overflow-auto overscroll-contain rounded-lg bg-card text-foreground sm:border sm:border-border sm:shadow-2xl"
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

/**
 * virtua's default item carries `contain: layout style`, and layout containment keeps a row's overflow out of the
 * scroller's scroll width: a row wider than the panel could not be scrolled to.
 */
function TextRow({ style, children, ref }: CustomItemComponentProps) {
  return (
    <div ref={ref} style={{ ...style, contain: "none" }} className="min-h-[1lh] whitespace-pre">
      {children}
    </div>
  )
}

function WindowedText({ content, scrollRef }: { content: string; scrollRef: RefObject<HTMLDivElement | null> }) {
  const rows = useMemo(() => indexRows(content), [content])
  // The widest row stays mounted so the horizontal scroll range holds still while scrolling down.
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
