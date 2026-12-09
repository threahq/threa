import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Copy, Check, ChevronDown, ChevronUp, Maximize2 } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD,
  formatCodeLanguage,
  normalizeCodeLanguage,
  resolveCodeBlockWrap,
} from "@threahq/types"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { useCodeViewerOptional } from "@/contexts/code-viewer-context"
import { useBlockCollapse } from "./use-block-collapse"
import { useMeasuredLineCount } from "./use-measured-line-count"
import { ensureHighlight, tryHighlightSync } from "./highlighter"
import { SettingsGearLink } from "@/components/in-context-settings/settings-gear-link"

const SCROLL_PRE_CLASSES = "[&>pre]:overflow-x-auto [&>pre]:whitespace-pre"
const WRAP_PRE_CLASSES = "[&>pre]:whitespace-pre-wrap [&>pre]:[overflow-wrap:anywhere]"

const HEADER_ICON_CLASSES =
  "flex size-6 shrink-0 items-center justify-center rounded-md transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
const HEADER_ICON_IDLE = "text-muted-foreground hover:bg-primary/15 hover:text-primary"

interface CodeBlockProps {
  language: string
  children: string
}

export default function CodeBlock({ language, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false)

  const preferencesContext = usePreferencesOptional()
  const codeViewer = useCodeViewerOptional()
  const threshold = preferencesContext?.preferences?.codeBlockCollapseThreshold ?? DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD
  const foldsLong = preferencesContext?.preferences?.codeBlockCollapseEnabled ?? true

  const trimmedCode = useMemo(() => children.trim(), [children])
  const languageId = normalizeCodeLanguage(language)
  const wrapMode = resolveCodeBlockWrap(preferencesContext?.preferences ?? {}, languageId)

  const bodyRef = useRef<HTMLDivElement | null>(null)

  const syncHtml = useMemo(() => tryHighlightSync(trimmedCode, language), [trimmedCode, language])
  const [html, setHtml] = useState<string | null>(syncHtml)
  const renderedColdRef = useRef(syncHtml === null)

  const measured = useMeasuredLineCount(bodyRef, [trimmedCode, html, wrapMode])
  const lineCount = measured.lineCount
  const collapsible = foldsLong && lineCount !== null && lineCount > threshold + 0.5
  const displayLineCount = lineCount !== null ? Math.max(1, Math.round(lineCount)) : 0

  const { collapsed, canToggle, toggle } = useBlockCollapse({
    kind: "code",
    hashNamespace: language,
    content: trimmedCode,
    collapsible,
  })

  const collapsedMaxHeight =
    collapsed && measured.lineHeightPx !== null ? (threshold + 0.5) * measured.lineHeightPx : undefined

  const handleCopy = useCallback(
    async (event: React.MouseEvent) => {
      event.stopPropagation()
      try {
        await navigator.clipboard.writeText(trimmedCode)
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      } catch {}
    },
    [trimmedCode]
  )

  useEffect(() => {
    if (syncHtml !== null) {
      setHtml(syncHtml)
      return
    }

    setHtml(null)

    let cancelled = false
    ensureHighlight(trimmedCode, language).then((result) => {
      if (cancelled) return
      if (result !== null) {
        setHtml(result)
        return
      }
      const escaped = trimmedCode.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      setHtml(`<pre><code>${escaped}</code></pre>`)
    })

    return () => {
      cancelled = true
    }
  }, [syncHtml, trimmedCode, language])

  const toggleLabel = collapsed
    ? `Expand ${displayLineCount} line${displayLineCount === 1 ? "" : "s"}`
    : "Collapse code block"

  const header = (
    <div className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/50 border-b border-border">
      <button
        type="button"
        onClick={toggle}
        disabled={!canToggle}
        aria-expanded={!collapsed}
        aria-label={toggleLabel}
        title={toggleLabel}
        className={cn(
          "flex items-center gap-1 min-w-0 flex-1 text-left",
          "text-[11px] font-medium text-muted-foreground font-mono",
          canToggle ? "hover:text-foreground cursor-pointer" : "cursor-default",
          "disabled:cursor-default"
        )}
      >
        {canToggle &&
          (collapsed ? (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
          ))}
        <span className="truncate">{formatCodeLanguage(languageId)}</span>
        {collapsed && (
          <span className="text-muted-foreground/80 font-normal shrink-0">
            — {displayLineCount} line{displayLineCount === 1 ? "" : "s"}, click to expand
          </span>
        )}
      </button>
      <SettingsGearLink
        setting={collapsible ? "code-collapse" : "code-wrap"}
        label="Code block settings"
        className={HEADER_ICON_IDLE}
      />
      {codeViewer && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            codeViewer.open({ code: trimmedCode, languageId })
          }}
          className={cn(HEADER_ICON_CLASSES, HEADER_ICON_IDLE)}
          title="Open full screen"
          aria-label="Open full screen"
        >
          <Maximize2 className="size-3.5" aria-hidden />
        </button>
      )}
      <button
        type="button"
        onClick={handleCopy}
        className={cn(
          HEADER_ICON_CLASSES,
          copied ? "bg-green-500/15 text-green-600 dark:text-green-400" : HEADER_ICON_IDLE
        )}
        title={copied ? "Copied!" : "Copy code"}
        aria-label={copied ? "Copied" : "Copy code"}
      >
        {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      </button>
    </div>
  )

  const bodyExpandable = collapsed && canToggle
  const bodyClickHandler = bodyExpandable ? toggle : undefined

  return (
    <div
      className="my-2 rounded-md overflow-hidden border border-border bg-muted/50 select-text [-webkit-touch-callout:default]"
      data-native-context="true"
      data-wrap={wrapMode}
    >
      {header}
      <div className="relative py-2">
        <div
          ref={bodyRef}
          className={cn("text-xs leading-snug", collapsed && "overflow-hidden", bodyExpandable && "cursor-pointer")}
          style={collapsedMaxHeight !== undefined ? { maxHeight: collapsedMaxHeight } : undefined}
          onClick={bodyClickHandler}
        >
          {html ? (
            <div
              className={cn(
                "[&>pre]:m-0 [&>pre]:px-2.5 [&>pre]:py-0 [&>pre]:text-xs [&>pre]:leading-snug [&>pre]:bg-transparent",
                wrapMode === "wrap" ? WRAP_PRE_CLASSES : SCROLL_PRE_CLASSES,
                renderedColdRef.current && "animate-in fade-in duration-200"
              )}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <pre
              className={cn(
                "m-0 px-2.5 py-0 text-xs font-mono leading-snug invisible",
                wrapMode === "wrap" ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "overflow-x-auto whitespace-pre"
              )}
              aria-hidden="true"
            >
              <code>{trimmedCode}</code>
            </pre>
          )}
        </div>
        {collapsed && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-b from-transparent to-muted/50"
          />
        )}
      </div>
    </div>
  )
}
