import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react"
import { ChevronDown, ChevronUp } from "lucide-react"
import {
  DEFAULT_MESSAGE_COLLAPSE_AT_HEIGHT,
  DEFAULT_MESSAGE_COLLAPSE_TO_HEIGHT,
  type UserPreferences,
} from "@threahq/types"
import { cn } from "@/lib/utils"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { SettingsGearLink } from "@/components/in-context-settings/settings-gear-link"
import { useBlockCollapse } from "./use-block-collapse"
import { useMeasuredLineCount } from "./use-measured-line-count"
import { InsideCollapsibleBlockProvider, MarkdownBlockProvider, type MarkdownBlockKind } from "./markdown-block-context"

export interface CollapsibleBodyGroup {
  collapsed: boolean
  toggleLabel: string | null
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void
}

interface CollapsibleBodyProps {
  kind: Extract<MarkdownBlockKind, "description" | "message">
  content: string
  threshold?: number
  collapseAtHeight?: number
  collapseToHeight?: number
  defaultCollapsed?: boolean
  children: ReactNode
  trailing?: ReactNode
  group?: CollapsibleBodyGroup
  onHeight?: (heightPx: number) => void
  onCollapsibleChange?: (collapsible: boolean) => void
}

const COLLAPSED_FADE_MASK = "linear-gradient(to bottom, black calc(100% - 1.5rem), transparent)"

export function CollapsibleBody({
  kind,
  content,
  threshold,
  collapseAtHeight,
  collapseToHeight,
  defaultCollapsed = true,
  children,
  trailing,
  group,
  onHeight,
  onCollapsibleChange,
}: CollapsibleBodyProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const { lineCount, lineHeightPx, heightPx, remeasure } = useMeasuredLineCount(bodyRef, [content], {
    measureLines: threshold !== undefined,
  })
  const [strippedChrome, setStrippedChrome] = useState<{ content: string; px: number } | null>(null)
  const chromePx = strippedChrome?.content === content ? strippedChrome.px : 0
  const fullHeightPx = heightPx === null || heightPx === undefined ? null : heightPx + chromePx
  const fullLineCount = lineCount !== null && lineHeightPx ? lineCount + chromePx / lineHeightPx : lineCount
  const lineCollapsible = threshold !== undefined && fullLineCount !== null && fullLineCount > threshold + 0.5
  const heightCollapsible = collapseAtHeight !== undefined && fullHeightPx !== null && fullHeightPx > collapseAtHeight
  const collapsible = heightCollapsible || lineCollapsible
  const own = useBlockCollapse({ kind, content, collapsible: collapsible && !group, defaultCollapsed })

  useLayoutEffect(() => {
    if (fullHeightPx !== null) onHeight?.(fullHeightPx)
  }, [fullHeightPx, onHeight])

  useLayoutEffect(() => {
    onCollapsibleChange?.(collapsible)
  }, [collapsible, onCollapsibleChange])

  const exceedsClamp = (height: number | null | undefined) =>
    collapseToHeight !== undefined && height !== null && height !== undefined && height > collapseToHeight
  const collapsed = group ? group.collapsed && exceedsClamp(heightPx) : own.collapsed
  const expanded = group ? !group.collapsed : !own.collapsed
  const takesOverNested = group ? collapsible || (group.collapsed && exceedsClamp(fullHeightPx)) : own.canToggle

  const wasTakingOverRef = useRef(false)
  const measuredContentRef = useRef(content)
  useLayoutEffect(() => {
    const wasTakingOver = wasTakingOverRef.current
    const contentChanged = measuredContentRef.current !== content
    wasTakingOverRef.current = takesOverNested
    measuredContentRef.current = content
    if (!takesOverNested) {
      setStrippedChrome(null)
      if (wasTakingOver) remeasure()
      return
    }
    const node = bodyRef.current
    if (wasTakingOver || contentChanged || !node || heightPx === null || heightPx === undefined) return
    const px = heightPx - node.scrollHeight
    if (px <= 0) return
    setStrippedChrome({ content, px })
    remeasure()
  }, [takesOverNested, heightPx, content, remeasure])

  let toggleLabel: string | null = null
  if (group) toggleLabel = group.toggleLabel
  else if (own.canToggle) toggleLabel = own.collapsed ? "Show more" : "Collapse"

  const collapsedMaxHeight = collapsed
    ? (collapseToHeight ??
      (threshold !== undefined && lineHeightPx !== null ? (threshold + 0.5) * lineHeightPx : undefined))
    : undefined

  const trailingRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const body = bodyRef.current
    const trailingRoot = trailingRef.current
    if (collapsedMaxHeight === undefined || !body || !trailingRoot) return
    let hidden: Element[] = []
    const release = () => {
      for (const el of hidden) el.removeAttribute("inert")
      hidden = []
    }
    const markClipped = () => {
      release()
      const clampBottom = body.getBoundingClientRect().top + collapsedMaxHeight
      const visit = (el: Element) => {
        const rect = el.getBoundingClientRect()
        if (rect.top >= clampBottom) {
          el.setAttribute("inert", "")
          hidden.push(el)
        } else if (rect.bottom > clampBottom) {
          for (const child of el.children) visit(child)
        }
      }
      visit(trailingRoot)
    }
    markClipped()
    const observer = new ResizeObserver(markClipped)
    observer.observe(trailingRoot)
    return () => {
      observer.disconnect()
      release()
    }
  }, [collapsedMaxHeight, heightPx])

  return (
    <div>
      <InsideCollapsibleBlockProvider active={takesOverNested}>
        <div
          ref={bodyRef}
          className={cn(collapsed && "overflow-hidden")}
          style={
            collapsed
              ? { maxHeight: collapsedMaxHeight, maskImage: COLLAPSED_FADE_MASK, WebkitMaskImage: COLLAPSED_FADE_MASK }
              : undefined
          }
        >
          {children}
          {trailing && (
            <div ref={trailingRef}>
              <MarkdownBlockProvider messageId={null}>{trailing}</MarkdownBlockProvider>
            </div>
          )}
        </div>
      </InsideCollapsibleBlockProvider>
      {toggleLabel && (
        <div className={cn("flex items-center gap-3", collapsed ? "-mt-4" : "-mt-1")}>
          <button
            type="button"
            onClick={group ? group.onToggle : own.toggle}
            aria-expanded={expanded}
            data-run-fold-toggle={group ? "" : undefined}
            className="-mx-2 flex cursor-pointer items-center gap-1 rounded-md px-2 py-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            {toggleLabel}
          </button>
          {kind === "message" && <SettingsGearLink setting="message-collapse" label="Long message settings" />}
        </div>
      )}
    </div>
  )
}

export interface MessageCollapseSettings {
  enabled: boolean
  collapseAtHeight: number
  collapseToHeight: number
}

export function resolveMessageCollapseSettings(preferences?: UserPreferences | null): MessageCollapseSettings {
  const collapseAtHeight = preferences?.messageCollapseAtHeight ?? DEFAULT_MESSAGE_COLLAPSE_AT_HEIGHT
  const collapseToHeight = preferences?.messageCollapseToHeight ?? DEFAULT_MESSAGE_COLLAPSE_TO_HEIGHT
  return {
    enabled: preferences?.messageCollapseEnabled ?? false,
    collapseAtHeight,
    collapseToHeight: Math.min(collapseToHeight, collapseAtHeight),
  }
}

export function useMessageCollapseSettings(): MessageCollapseSettings {
  const preferences = usePreferencesOptional()
  return resolveMessageCollapseSettings(preferences?.preferences)
}

export function useCollapsibleProbe() {
  const collapsibleRef = useRef(false)
  const onCollapsibleChange = useCallback((collapsible: boolean) => {
    collapsibleRef.current = collapsible
  }, [])
  const isCollapsible = useCallback(() => collapsibleRef.current, [])
  return { onCollapsibleChange, isCollapsible }
}
