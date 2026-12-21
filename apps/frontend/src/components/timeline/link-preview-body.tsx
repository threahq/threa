import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ChevronsDown, ChevronsUp } from "@/components/icons"
import { cn } from "@/lib/utils"
import { useLinkPreviewCollapse } from "@/hooks/use-link-preview-collapse"

export const LINK_PREVIEW_BODY_HEIGHT_PX = 200
const BODY_HEIGHT_CLASS = "max-h-[200px]"

interface LinkPreviewBodyProps {
  children: ReactNode
  messageId: string | undefined
  previewId: string
}

export function LinkPreviewBody({ children, messageId, previewId }: LinkPreviewBodyProps) {
  const { expanded, toggle } = useLinkPreviewCollapse(messageId, previewId)
  const innerRef = useRef<HTMLDivElement>(null)
  const [naturalHeight, setNaturalHeight] = useState(0)

  useLayoutEffect(() => {
    const el = innerRef.current
    if (!el) return
    setNaturalHeight(el.scrollHeight)
  }, [children])

  useEffect(() => {
    const el = innerRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      setNaturalHeight(el.scrollHeight)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const overflows = naturalHeight > LINK_PREVIEW_BODY_HEIGHT_PX + 1
  const showToggle = overflows || expanded

  const handleToggle = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      toggle()
    },
    [toggle]
  )

  return (
    <>
      <div className={cn("relative overflow-hidden", !expanded && BODY_HEIGHT_CLASS)}>
        <div ref={innerRef}>{children}</div>
        {!expanded && overflows && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent"
          />
        )}
      </div>
      <button
        type="button"
        onClick={showToggle ? handleToggle : undefined}
        aria-hidden={showToggle ? undefined : true}
        aria-expanded={showToggle ? expanded : undefined}
        tabIndex={showToggle ? 0 : -1}
        className={cn(
          "flex w-full items-center justify-center gap-1 border-t bg-muted/20 px-3 py-1",
          "text-[11px] font-medium text-muted-foreground transition-colors",
          showToggle ? "hover:bg-muted/40 hover:text-foreground" : "invisible pointer-events-none"
        )}
      >
        {expanded ? (
          <>
            <ChevronsUp className="h-3 w-3" aria-hidden="true" />
            Show less
          </>
        ) : (
          <>
            <ChevronsDown className="h-3 w-3" aria-hidden="true" />
            Show more
          </>
        )}
      </button>
    </>
  )
}
