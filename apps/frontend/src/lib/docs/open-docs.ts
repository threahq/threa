const openCounts = new Map<string, number>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

export function registerOpenDoc(docId: string): () => void {
  const count = openCounts.get(docId) ?? 0
  openCounts.set(docId, count + 1)
  if (count === 0) notify()

  return () => {
    const remaining = openCounts.get(docId)! - 1
    if (remaining > 0) {
      openCounts.set(docId, remaining)
      return
    }
    openCounts.delete(docId)
    notify()
  }
}

export function getOpenDocIds(): string[] {
  return [...openCounts.keys()]
}

export function subscribeOpenDocs(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetOpenDocsForTest(): void {
  openCounts.clear()
  listeners.clear()
}
