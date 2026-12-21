import {
  Children,
  cloneElement,
  isValidElement,
  useCallback,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { cn } from "@/lib/utils"
import { useLongPress } from "@/hooks/use-long-press"
import { useCoarsePointer } from "@/hooks/use-pointer"

const PAD_PX = 12

interface PreviewAnchorProps {
  ref: React.RefCallback<HTMLElement>
  onTouchStart: (e: React.TouchEvent) => void
  onTouchEnd: () => void
  onTouchMove: (e: React.TouchEvent) => void
  onTouchCancel: () => void
  onContextMenu: (e: React.MouseEvent) => void
  onClickCapture: (e: React.MouseEvent) => void
  style: React.CSSProperties
}

const ANCHOR_STYLE: React.CSSProperties = {
  WebkitUserSelect: "none",
  userSelect: "none",
  WebkitTouchCallout: "none",
}

interface UseStreamTitlePreviewResult {
  anchorProps: PreviewAnchorProps | null
  overlay: ReactNode
}

interface PreviewAnchor {
  target: HTMLElement
  inBar: boolean
  left: number
  top: number
  height: number
}

export function useStreamTitlePreview(name: string): UseStreamTitlePreviewResult {
  const isTouch = useCoarsePointer()
  const [anchor, setAnchor] = useState<PreviewAnchor | null>(null)
  const anchorRef = useRef<HTMLElement | null>(null)
  const setAnchorEl = useCallback<React.RefCallback<HTMLElement>>((node) => {
    anchorRef.current = node
  }, [])
  const firedRef = useRef(false)

  const longPress = useLongPress({
    onLongPress: () => {
      firedRef.current = true
      const el = anchorRef.current
      if (!el) return
      const labelRect = el.getBoundingClientRect()
      const textLeft = labelRect.left + parseFloat(getComputedStyle(el).paddingLeft)
      const bar = el.closest("header")
      if (bar) {
        setAnchor({
          target: bar,
          inBar: true,
          left: textLeft - bar.getBoundingClientRect().left,
          top: 0,
          height: 0,
        })
      } else {
        setAnchor({
          target: document.body,
          inBar: false,
          left: textLeft,
          top: labelRect.top,
          height: labelRect.height,
        })
      }
    },
    enabled: isTouch,
  })

  if (!isTouch) return { anchorProps: null, overlay: null }

  const close = () => setAnchor(null)
  const anchorProps: PreviewAnchorProps = {
    ref: setAnchorEl,
    style: ANCHOR_STYLE,
    onTouchStart: (e) => {
      firedRef.current = false
      longPress.handlers.onTouchStart(e)
    },
    onTouchEnd: () => {
      longPress.handlers.onTouchEnd()
      close()
    },
    onTouchMove: (e) => longPress.handlers.onTouchMove(e),
    onTouchCancel: () => {
      longPress.handlers.onTouchCancel()
      close()
    },
    onContextMenu: (e) => longPress.handlers.onContextMenu(e),
    onClickCapture: (e) => {
      if (firedRef.current) {
        firedRef.current = false
        e.preventDefault()
        e.stopPropagation()
      }
    },
  }

  const left = anchor ? Math.max(anchor.left - PAD_PX, 0) : 0
  const overlay =
    anchor &&
    createPortal(
      <div
        className={cn(
          "pointer-events-none flex items-center bg-background text-foreground origin-left animate-in fade-in-0 zoom-in-95 duration-150",
          anchor.inBar ? "absolute right-0 top-0 z-10" : "fixed z-50"
        )}
        style={{
          left,
          paddingLeft: PAD_PX,
          paddingRight: 16,
          ...(anchor.inBar
            ? { minHeight: "100%" }
            : {
                top: anchor.top,
                minHeight: anchor.height,
                maxWidth: `calc(100vw - ${left}px)`,
              }),
        }}
      >
        <span className="break-words text-base font-semibold">{name}</span>
      </div>,
      anchor.target
    )

  return { anchorProps, overlay }
}

interface StreamTitlePreviewProps {
  name: string
  children: ReactElement
}

type SpreadableProps = PreviewAnchorProps & { children?: ReactNode }

export function StreamTitlePreview({ name, children }: StreamTitlePreviewProps): ReactNode {
  const { anchorProps, overlay } = useStreamTitlePreview(name)

  if (!anchorProps || !isValidElement(children)) return children

  const child = Children.only(children) as ReactElement<SpreadableProps>
  const enhanced = cloneElement<SpreadableProps>(child, anchorProps)

  return (
    <>
      {enhanced}
      {overlay}
    </>
  )
}
