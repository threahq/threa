import { useState, useEffect, useRef, useSyncExternalStore } from "react"
import type { StreamEvent } from "@threahq/types"

export interface NewMessageFlash {
  has(eventId: string): boolean
  readonly size: number
  subscribe(listener: () => void): () => void
}

function createNewMessageFlash() {
  let ids: ReadonlySet<string> = new Set()
  const listeners = new Set<() => void>()
  const flash: NewMessageFlash & { ids(): ReadonlySet<string>; set(next: ReadonlySet<string>): void } = {
    has: (eventId) => ids.has(eventId),
    ids: () => ids,
    get size() {
      return ids.size
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      ids = next
      for (const listener of listeners) listener()
    },
  }
  return flash
}

export function useIsNewMessage(flash: NewMessageFlash | undefined, eventId: string | undefined): boolean {
  return useSyncExternalStore(flash?.subscribe ?? noopSubscribe, () =>
    flash && eventId !== undefined ? flash.has(eventId) : false
  )
}

const noopSubscribe = () => () => {}

export function useNewMessageIndicator(
  events: StreamEvent[],
  currentUserId: string | undefined,
  streamId: string,
  lastReadEventId?: string | null,
  overlayReadIds?: ReadonlySet<string>,
  isAttentive: boolean = true
): NewMessageFlash {
  const [flash] = useState(createNewMessageFlash)
  const knownEventIdsRef = useRef<Set<string> | null>(null)
  const trackedIdsRef = useRef<Set<string>>(new Set())
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())

  useEffect(() => {
    knownEventIdsRef.current = null
    trackedIdsRef.current = new Set()
    flash.set(new Set())
    for (const t of timersRef.current) clearTimeout(t)
    timersRef.current = new Set()

    return () => {
      for (const t of timersRef.current) clearTimeout(t)
    }
  }, [streamId, flash])

  useEffect(() => {
    if (events.length === 0) return
    if (currentUserId === undefined) return

    if (knownEventIdsRef.current === null) {
      knownEventIdsRef.current = new Set(events.map((e) => e.id))
      return
    }

    const lastReadIndex = lastReadEventId ? events.findIndex((e) => e.id === lastReadEventId) : -1

    const freshIds: string[] = []
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (lastReadIndex >= 0 && i <= lastReadIndex) break
      if (knownEventIdsRef.current.has(event.id)) break
      const messageId = (event.payload as { messageId?: string } | null)?.messageId
      if (
        isAttentive &&
        !trackedIdsRef.current.has(event.id) &&
        event.actorId !== currentUserId &&
        event.actorType === "user" &&
        (event.eventType === "message_created" || event.eventType === "companion_response") &&
        !(messageId && overlayReadIds?.has(messageId))
      ) {
        freshIds.push(event.id)
      }
      knownEventIdsRef.current.add(event.id)
    }

    if (freshIds.length === 0) return

    for (const id of freshIds) trackedIdsRef.current.add(id)

    flash.set(new Set([...flash.ids(), ...freshIds]))

    const timer = setTimeout(() => {
      timersRef.current.delete(timer)
      for (const id of freshIds) trackedIdsRef.current.delete(id)
      const expired = new Set(freshIds)
      flash.set(new Set([...flash.ids()].filter((id) => !expired.has(id))))
    }, 2000)
    timersRef.current.add(timer)
  }, [events, currentUserId, lastReadEventId, overlayReadIds, isAttentive, flash])

  return flash
}
