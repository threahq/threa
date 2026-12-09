import { useCallback, useLayoutEffect, useRef, useState } from "react"

type Measurable = { getBoundingClientRect: () => DOMRect }

export function useComposerAnchor(open: boolean) {
  const triggerRef = useRef<HTMLElement | null>(null)
  const cardRef = useRef<HTMLElement | null>(null)
  const expandedRef = useRef(false)
  const [anchored, setAnchored] = useState(false)

  const resolve = useCallback(() => {
    const trigger = triggerRef.current
    const card = trigger?.closest<HTMLElement>("[data-composer-card]") ?? null
    cardRef.current = card
    expandedRef.current = trigger?.closest("[data-composer-expanded]") != null
    setAnchored(card != null)
  }, [])

  const setTriggerRef = useCallback(
    (node: HTMLElement | null) => {
      triggerRef.current = node
      resolve()
    },
    [resolve]
  )

  useLayoutEffect(() => {
    if (open) resolve()
  }, [open, resolve])

  const virtualRef = useRef<Measurable>({
    getBoundingClientRect: () => {
      const card = cardRef.current?.getBoundingClientRect()
      const trigger = triggerRef.current?.getBoundingClientRect()
      if (!card) return trigger ?? new DOMRect()
      const triggerTop = trigger && trigger.height > 0 ? trigger.top : card.bottom
      const top = expandedRef.current ? triggerTop : card.top
      return new DOMRect(card.left, top, card.width, 0)
    },
  })

  return { setTriggerRef, anchor: anchored ? virtualRef.current : null }
}
