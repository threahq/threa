import { useLayoutEffect, useState, type RefCallback, type RefObject } from "react"
import { paneLanding } from "@/components/panes/pane-glide"

function observeWidth(element: HTMLElement, onWidth: (width: number) => void): () => void {
  let held = false
  let live = true
  const measure = () => {
    if (live) onWidth(element.clientWidth)
  }
  measure()
  const observer = new ResizeObserver(() => {
    if (held) return
    const landing = paneLanding(element)
    if (!landing) return measure()
    held = true
    void landing.then(() => {
      held = false
      measure()
    })
  })
  observer.observe(element)
  return () => {
    live = false
    observer.disconnect()
  }
}

export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    return observeWidth(el, setWidth)
  }, [ref])

  return width
}

export function useMeasuredWidth<T extends HTMLElement>(): [RefCallback<T>, number] {
  const [element, setElement] = useState<T | null>(null)
  const [width, setWidth] = useState(0)

  useLayoutEffect(() => {
    if (!element) return
    return observeWidth(element, setWidth)
  }, [element])

  return [setElement, width]
}
