import { useRef } from "react"
import { replaceEqualDeep } from "@tanstack/react-query"

export function shareById<T extends { id: string }>(prev: readonly T[], next: readonly T[]): T[] {
  const prevById = new Map(prev.map((item) => [item.id, item]))
  let same = prev.length === next.length
  const shared = next.map((item, index) => {
    const before = prevById.get(item.id)
    const kept = before ? replaceEqualDeep(before, item) : item
    if (kept !== prev[index]) same = false
    return kept
  })
  return same ? (prev as T[]) : shared
}

export function useShared<T>(value: T, share: (prev: T, next: T) => T): T {
  const ref = useRef(value)
  ref.current = share(ref.current, value)
  return ref.current
}

export function shareMap<K, V>(prev: Map<K, V>, next: Map<K, V>): Map<K, V> {
  if (prev.size !== next.size) return next
  for (const [key, value] of next) {
    if (!prev.has(key)) return next
    const held = prev.get(key)
    if (replaceEqualDeep(held, value) !== held) return next
  }
  return prev
}

export function createStableSelect<I, O>(pick: (input: I) => O): (input: I) => O {
  let held: O | undefined
  return (input) => {
    held = replaceEqualDeep(held, pick(input))
    return held as O
  }
}
