import { useCallback, useEffect, useRef } from "react"
import { useAutoReadAttention } from "@/hooks/use-auto-mark-as-read"
import type { RowReadState } from "@/components/timeline/read-frontier-context"
import type { ConversationRowRead } from "@/components/message/conversation-read-context"
import type { RenderableMessage } from "@/components/message/message-item"
import { usePaneCovered } from "@/components/panes"

function autoReadDebug(...args: unknown[]) {
  if (typeof window !== "undefined" && (window as { __threaAutoReadDebug?: boolean }).__threaAutoReadDebug) {
    console.debug("[auto-read]", ...args)
  }
}

const DWELL_MS = 1_000

const DEBOUNCE_MS = 2_000

interface UseConversationAutoReadOptions {
  containerRef: React.RefObject<HTMLElement | null>
  messages: RenderableMessage[]
  rootStreamId: string
  rowState: ConversationRowRead["state"]
  markRead: (messageId: string) => Promise<void>
  registerExplicitUnread: (listener: (() => void) | null) => void
  getReadTruth: (streamId: string) => { lastReadSequence: string | null; readMessageIds: readonly string[] }
  disabled?: boolean
}

export function useConversationAutoRead({
  containerRef,
  messages,
  rootStreamId,
  rowState,
  markRead,
  registerExplicitUnread,
  getReadTruth,
  disabled = false,
}: UseConversationAutoReadOptions): void {
  const covered = usePaneCovered()
  const canAutoRead = useAutoReadAttention() && !disabled && !covered
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const canAutoReadRef = useRef(canAutoRead)
  canAutoReadRef.current = canAutoRead

  const eligible = messages.filter((m) => !m.id.startsWith("temp_"))
  const eligibleIdsKey = eligible.map((m) => m.id).join(",")
  const eligibleRef = useRef(eligible)
  eligibleRef.current = eligible
  const rowStateRef = useRef(rowState)
  rowStateRef.current = rowState
  const rootStreamIdRef = useRef(rootStreamId)
  rootStreamIdRef.current = rootStreamId
  const markReadRef = useRef(markRead)
  markReadRef.current = markRead

  const seenRef = useRef(new Set<string>())
  const suppressedRef = useRef(new Set<string>())
  const dwellTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastMarkedRef = useRef<string | null>(null)
  const pinAttendedRef = useRef(false)
  const pinBlurredAfterAttendedRef = useRef(false)

  const stateOf = useCallback(
    (m: RenderableMessage): RowReadState =>
      rowStateRef.current(m.streamId ?? rootStreamIdRef.current, m.id, m.sequence, m.createdAt),
    []
  )

  const evaluate = useCallback(() => {
    debounceRef.current = null
    if (disabledRef.current) return
    if (suppressedRef.current.size > 0) {
      autoReadDebug("evaluate: pinned", { suppressed: [...suppressedRef.current] })
      return
    }
    const rows = eligibleRef.current
    let targetIdx = -1
    for (let i = 0; i < rows.length; i++) {
      if (seenRef.current.has(rows[i].id)) targetIdx = i
    }
    if (targetIdx < 0) {
      autoReadDebug("evaluate: nothing seen", { eligible: rows.map((m) => m.id) })
      return
    }
    const target = rows[targetIdx]
    if (lastMarkedRef.current === target.id) return
    let anyUnread = false
    for (let i = 0; i <= targetIdx && !anyUnread; i++) {
      if (stateOf(rows[i]) === "unread") anyUnread = true
    }
    if (!anyUnread) {
      autoReadDebug("evaluate: nothing unread at/below target", {
        target: target.id,
        states: rows.slice(0, targetIdx + 1).map((m) => `${m.id}=${stateOf(m)}`),
      })
      return
    }
    autoReadDebug("evaluate: firing markRead", { target: target.id })
    lastMarkedRef.current = target.id
    markReadRef.current(target.id).catch((err) => {
      autoReadDebug("markRead failed", err)
      if (lastMarkedRef.current === target.id) lastMarkedRef.current = null
    })
  }, [stateOf])

  const scheduleEvaluate = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(evaluate, DEBOUNCE_MS)
  }, [evaluate])

  const pin = useCallback(() => {
    autoReadDebug("pin engaged")
    seenRef.current.clear()
    for (const timer of dwellTimersRef.current.values()) clearTimeout(timer)
    dwellTimersRef.current.clear()
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    lastMarkedRef.current = null
    for (const m of eligibleRef.current) suppressedRef.current.add(m.id)
    pinAttendedRef.current = canAutoReadRef.current
    pinBlurredAfterAttendedRef.current = false
  }, [])

  const releasePin = useCallback(() => {
    suppressedRef.current.clear()
    pinAttendedRef.current = false
    pinBlurredAfterAttendedRef.current = false
    scheduleEvaluate()
  }, [scheduleEvaluate])

  useEffect(() => {
    registerExplicitUnread(pin)
    return () => registerExplicitUnread(null)
  }, [registerExplicitUnread, pin])

  useEffect(() => {
    if (suppressedRef.current.size === 0) {
      pinAttendedRef.current = false
      pinBlurredAfterAttendedRef.current = false
      return
    }
    if (canAutoRead) {
      if (pinBlurredAfterAttendedRef.current) {
        autoReadDebug("pin: released on re-attention")
        releasePin()
      } else {
        pinAttendedRef.current = true
      }
    } else if (pinAttendedRef.current) {
      pinBlurredAfterAttendedRef.current = true
    }
  }, [canAutoRead, releasePin])

  const cancelDwell = (id: string) => {
    const timer = dwellTimersRef.current.get(id)
    if (timer) {
      clearTimeout(timer)
      dwellTimersRef.current.delete(id)
    }
  }

  useEffect(() => {
    if (!canAutoRead || eligibleIdsKey === "") {
      autoReadDebug("observer: off", { canAutoRead, eligible: eligibleIdsKey })
      return
    }
    if (typeof IntersectionObserver === "undefined") return
    const container = containerRef.current
    if (!container) return
    const eligibleIds = new Set(eligibleRef.current.map((m) => m.id))
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.messageId
        if (!id) continue
        if (entry.isIntersecting) {
          if (seenRef.current.has(id) || suppressedRef.current.has(id)) continue
          if (dwellTimersRef.current.has(id)) continue
          dwellTimersRef.current.set(
            id,
            setTimeout(() => {
              dwellTimersRef.current.delete(id)
              seenRef.current.add(id)
              autoReadDebug("seen", { id })
              scheduleEvaluate()
            }, DWELL_MS)
          )
        } else {
          suppressedRef.current.delete(id)
          cancelDwell(id)
        }
      }
    })
    const armRowsIn = (root: ParentNode): number => {
      let armed = 0
      for (const el of root.querySelectorAll<HTMLElement>("[data-message-row]")) {
        const id = el.dataset.messageId
        if (id && eligibleIds.has(id)) {
          io.observe(el)
          armed++
        }
      }
      return armed
    }
    const observed = armRowsIn(container)
    autoReadDebug("observer: armed", { eligible: [...eligibleIds], observed })

    let mutations: MutationObserver | null = null
    if (typeof MutationObserver !== "undefined") {
      mutations = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue
            const self = node as HTMLElement
            if (self.matches("[data-message-row]")) {
              const id = self.dataset.messageId
              if (id && eligibleIds.has(id)) io.observe(self)
            }
            armRowsIn(self)
          }
          for (const node of record.removedNodes) {
            if (!(node instanceof Element)) continue
            for (const el of [
              ...(node.matches("[data-message-row]") ? [node as HTMLElement] : []),
              ...node.querySelectorAll<HTMLElement>("[data-message-row]"),
            ]) {
              io.unobserve(el)
              const id = el.dataset.messageId
              if (!id) continue
              suppressedRef.current.delete(id)
              cancelDwell(id)
            }
          }
        }
      })
      mutations.observe(container, { childList: true, subtree: true })
    }

    return () => {
      mutations?.disconnect()
      io.disconnect()
      for (const timer of dwellTimersRef.current.values()) clearTimeout(timer)
      dwellTimersRef.current.clear()
    }
  }, [canAutoRead, eligibleIdsKey, containerRef, scheduleEvaluate])

  const prevTruthRef = useRef<Map<string, { seq: bigint | null; overlay: Set<string> }> | null>(null)
  useEffect(() => {
    const eligibleIds = new Set(eligibleRef.current.map((m) => m.id))
    for (const id of suppressedRef.current) if (!eligibleIds.has(id)) suppressedRef.current.delete(id)
    for (const id of seenRef.current) if (!eligibleIds.has(id)) seenRef.current.delete(id)

    const streamIds = new Set<string>([rootStreamIdRef.current])
    for (const m of eligibleRef.current) if (m.streamId) streamIds.add(m.streamId)
    const next = new Map<string, { seq: bigint | null; overlay: Set<string> }>()
    for (const streamId of streamIds) {
      const truth = getReadTruth(streamId)
      next.set(streamId, {
        seq: truth.lastReadSequence != null ? BigInt(truth.lastReadSequence) : null,
        overlay: new Set(truth.readMessageIds),
      })
    }
    const prev = prevTruthRef.current
    prevTruthRef.current = next
    if (!prev) return

    for (const [streamId, truth] of next) {
      const before = prev.get(streamId)
      if (!before) continue
      const seqRegressed = truth.seq != null && before.seq != null && truth.seq < before.seq
      const advanced = truth.seq != null && before.seq != null && truth.seq > before.seq
      let overlayDropped = false
      if (!advanced) {
        for (const id of before.overlay) {
          if (!truth.overlay.has(id)) {
            overlayDropped = true
            break
          }
        }
      }
      if (!seqRegressed && !overlayDropped) continue
      for (const m of eligibleRef.current) {
        if ((m.streamId ?? rootStreamIdRef.current) !== streamId) continue
        const wasCovered =
          before.overlay.has(m.id) || (m.sequence != null && before.seq != null && BigInt(m.sequence) <= before.seq)
        if (wasCovered && stateOf(m) === "unread") {
          autoReadDebug("pin: read-truth regression", { streamId, row: m.id })
          pin()
          return
        }
      }
    }
  }, [rowState, eligibleIdsKey, rootStreamId, getReadTruth, stateOf, pin])

  useEffect(
    () => () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        evaluate()
      }
    },
    [evaluate]
  )
}
