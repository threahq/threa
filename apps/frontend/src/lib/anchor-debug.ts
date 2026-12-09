/**
 * Diagnostic ring buffer for the timeline landing/guard path, enabled only when
 * a caller sets `window.__anchorDebug = []` before the page boots. Temporary:
 * this exists to capture a hosted-only landing drift, not to ship.
 */
export interface AnchorDebugEvent {
  t: number
  event: string
  [key: string]: unknown
}

const MAX_EVENTS = 400

export function recordAnchorDebug(event: string, data: Record<string, unknown> = {}): void {
  const target = window as unknown as { __anchorDebug?: AnchorDebugEvent[] }
  if (!target.__anchorDebug) return
  target.__anchorDebug.push({ t: Math.round(performance.now()), event, ...data })
  if (target.__anchorDebug.length > MAX_EVENTS) target.__anchorDebug.shift()
}
