export interface VisibleRow {
  id: string
  top: number
  bottom: number
}

export interface ViewportBounds {
  top: number
  bottom: number
}

export function readViewportBounds(el: HTMLElement): ViewportBounds {
  const rect = el.getBoundingClientRect()
  const composerH = Number.parseFloat(getComputedStyle(el).getPropertyValue("--composer-height")) || 0
  return { top: rect.top, bottom: rect.bottom - composerH }
}

export function collectRowRects(
  el: HTMLElement,
  key: "eventId" | "messageId",
  accept?: (id: string) => boolean
): VisibleRow[] {
  const rowEls = el.querySelectorAll<HTMLElement>(key === "eventId" ? "[data-event-id]" : "[data-message-id]")
  const rows: VisibleRow[] = []
  const seen = new Set<string>()
  for (let i = 0; i < rowEls.length; i++) {
    const id = rowEls[i].dataset[key]
    if (!id || seen.has(id) || (accept && !accept(id))) continue
    seen.add(id)
    const r = rowEls[i].getBoundingClientRect()
    rows.push({ id, top: r.top, bottom: r.bottom })
  }
  return rows
}

export function pickVisibleRows(rows: VisibleRow[], bounds: ViewportBounds): VisibleRow[] {
  return rows.filter((row) => row.top < bounds.bottom && row.bottom > bounds.top)
}
