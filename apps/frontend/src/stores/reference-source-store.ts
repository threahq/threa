import type { JSONContent } from "@threahq/types"

export interface ReferenceSource {
  contentJson: JSONContent
  revision: number | null
  contentMarkdown: string
}

const sources = new Map<string, ReferenceSource[]>()

export function registerReferenceSource(messageId: string, source: ReferenceSource): () => void {
  const registered = sources.get(messageId)
  if (registered) registered.push(source)
  else sources.set(messageId, [source])
  return () => {
    const remaining = sources.get(messageId)
    if (!remaining) return
    const at = remaining.lastIndexOf(source)
    if (at >= 0) remaining.splice(at, 1)
    if (remaining.length === 0) sources.delete(messageId)
  }
}

export function getReferenceSource(messageId: string): ReferenceSource | null {
  return sources.get(messageId)?.at(-1) ?? null
}

export function resetReferenceSourceStoreCache(): void {
  sources.clear()
}
